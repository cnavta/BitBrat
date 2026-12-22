/**
 * Sprint 384 (BL-024): sends a short progress message to the channel a request came from.
 *
 * The destination always comes from the stored request, never from the caller. The message is a new event with its own
 * correlation ID: reusing the request's ID would mark the request as finished.
 */
import { createHash, randomUUID } from 'crypto';
import type { RedisClientType } from 'redis';
import type { Logger } from '../../common/logging';
import { createDerivedEvent } from '../../common/events/derived-event';
import type { InternalEventV2 } from '../../types/events';
import type { ClaimCheckService } from '../claim-check/claim-check-service';

export const PROGRESS_TOOL = 'agent.sendProgressUpdate';
export const PROGRESS_TOPIC = 'internal.egress.v1';
export const MAX_UPDATES_PER_REQUEST = 3;
/** tool-orchestrator retries a timed-out call, so an identical message inside this time is the same one. */
const DUPLICATE_WINDOW_SECONDS = 60;
/** Longer than any stored request lives (CLAIM_CHECK_MAX_TTL_SECONDS defaults to one hour). */
const COUNT_EXPIRY_SECONDS = 2 * 60 * 60;

export type ProgressUpdateResult =
  | { sent: true }
  | {
      sent: false;
      reason:
        | 'no_correlation_id'
        | 'no_user'
        | 'request_not_found'
        | 'not_your_request'
        | 'already_sent'
        | 'limit_reached'
        | 'unavailable';
    };

export interface ProgressUpdateRequest {
  message: string;
  emoji?: string;
  correlationId?: string;
  userId?: string;
}

export class ProgressUpdateSender {
  constructor(
    private readonly claims: Pick<ClaimCheckService, 'retrieveEventClaim'>,
    private readonly redis: Pick<RedisClientType, 'set' | 'incr' | 'decr' | 'del'>,
    private readonly publish: (topic: string, event: InternalEventV2) => Promise<void>,
    private readonly source: string,
    private readonly logger: Logger
  ) {}

  /** Never throws: a failed update must not break the request it reports on. */
  async send(request: ProgressUpdateRequest): Promise<ProgressUpdateResult> {
    const { correlationId } = request;
    let result: ProgressUpdateResult;
    try {
      result = await this.trySend(request);
    } catch (error: any) {
      this.logger.warn('utility.progress_update.failed', { correlationId, error: error?.message });
      return { sent: false, reason: 'unavailable' };
    }
    this.logger.info(result.sent ? 'utility.progress_update.sent' : 'utility.progress_update.not_sent', {
      correlationId,
      ...result,
    });
    return result;
  }

  private async trySend({ message, emoji, correlationId, userId }: ProgressUpdateRequest): Promise<ProgressUpdateResult> {
    if (!correlationId) return { sent: false, reason: 'no_correlation_id' };
    if (!userId) return { sent: false, reason: 'no_user' };

    const original = (await this.claims.retrieveEventClaim(correlationId))?.event;
    if (!original) return { sent: false, reason: 'request_not_found' };
    if (!belongsTo(original, userId)) return { sent: false, reason: 'not_your_request' };

    const text = emoji ? `${emoji} ${message}` : message;
    const keyPrefix = `bitbrat:utility:progress:${correlationId}`;
    const sentKey = `${keyPrefix}:sent:${createHash('sha256').update(text).digest('hex')}`;
    const countKey = `${keyPrefix}:count`;

    if (!(await this.redis.set(sentKey, '1', { NX: true, EX: DUPLICATE_WINDOW_SECONDS }))) {
      return { sent: false, reason: 'already_sent' };
    }
    // Create the counter with its expiry first, so it can never be left without one.
    await this.redis.set(countKey, '0', { NX: true, EX: COUNT_EXPIRY_SECONDS });
    if ((await this.redis.incr(countKey)) > MAX_UPDATES_PER_REQUEST) return { sent: false, reason: 'limit_reached' };

    try {
      await this.publish(PROGRESS_TOPIC, this.buildEvent(original, text));
    } catch (error) {
      // Nothing went out: let a retry send it, and do not count it.
      await Promise.allSettled([this.redis.del(sentKey), this.redis.decr(countKey)]);
      throw error;
    }
    return { sent: true };
  }

  /** The same shape as FeedbackMiddleware's template messages, which egress already delivers. */
  private buildEvent(original: InternalEventV2, text: string): InternalEventV2 {
    return {
      ...createDerivedEvent(original, {
        type: 'chat.message.v1',
        source: this.source,
        message: null,
        payload: { type: 'chat.message.v1' },
      }),
      candidates: [
        {
          id: `progress-${randomUUID()}`,
          kind: 'text',
          source: this.source,
          createdAt: new Date().toISOString(),
          status: 'proposed',
          priority: 0,
          confidence: 1,
          text,
          format: 'plain',
          reason: 'Progress update from the agent',
          metadata: { originalCorrelationId: original.correlationId },
        },
      ],
      routing: { stage: 'response', slip: [], history: [] },
    };
  }
}

/** llm-bot sends the platform user ID, or the external ID for a user auth does not know. */
function belongsTo(event: InternalEventV2, userId: string): boolean {
  const { user, external } = event.identity ?? {};
  return (
    (!!user?.id && user.id === userId) ||
    (!!external?.id && (external.id === userId || `${external.platform}:${external.id}` === userId))
  );
}
