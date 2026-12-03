/**
 * NATS JetStream Driver
 *
 * Purpose:
 * - Implements the MessagePublisher and MessageSubscriber interfaces on top of NATS + JetStream.
 * - Supports BUS_PREFIX for subject namespacing and optional queue groups for competing consumers.
 *
 * Key environment variables:
 * - NATS_URL: connection URL (e.g., nats://localhost:4222).
 * - BUS_PREFIX: optional subject prefix, e.g., "dev." so subjects become dev.internal.bot.requests.v1
 * - NATS_STREAM_MAX_AGE_SECONDS: optional; how long the stream keeps messages (default 7 days).
 *
 * Stream: one JetStream stream, BITBRAT, capturing `<BUS_PREFIX>>`. Every message is deleted after
 * max_age (7 days by default); ensureStream() creates the stream with it and corrects an existing
 * stream whose max_age differs. A publish with `options.ttlSeconds` (heartbeats) also gets a shorter
 * per-message TTL; see ensureMessageTtl().
 *
 * Notes for LLM agents:
 * - Use '../services/message-bus' factories; do not import this file directly from business logic.
 * - Delivery is at-least-once; keep handlers idempotent. JetStream durable consumers are used by default.
 */
import { connect, StringCodec, NatsConnection, JetStreamClient, consumerOpts, createInbox, headers as natsHeaders, JetStreamManager } from 'nats';
import { logger } from '../../common/logging';
import { counters } from '../../common/counters';
import type { AttributeMap, MessageHandler, MessagePublisher, MessageSubscriber, PublishOptions, SubscribeOptions, UnsubscribeFn } from './index';
import { normalizeAttributes } from './attributes';
import { buildDedupeKey, dedupeShouldDrop, getDedupeTtlMs, isDedupeDisabled } from './dedupe';

/**
 * JetStream ack-wait (seconds): how long the server waits for an ack before redelivering. While a
 * slow handler runs we additionally call `msg.working()` periodically to reset this timer (lease
 * extension), so a slow-but-successful handler is not redelivered -> no duplicate egress.
 */
function getAckWaitSeconds(): number {
  const raw = process.env.NATS_ACK_WAIT_SECONDS;
  if (raw == null || raw === '') return 60;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 60;
}

// NATS string codec used for JSON payload encoding/decoding
const sc = StringCodec();

const ensuredStreams = new Set<string>();

/** The single stream this driver manages; it captures `<BUS_PREFIX>>`. */
const STREAM_NAME = 'BITBRAT';

/**
 * Default stream max_age: 7 days. Keep it equal to architecture.yaml
 * infrastructure.docker.messaging.config.retention (a unit test checks this; Bits do not read
 * architecture.yaml at runtime).
 */
export const DEFAULT_STREAM_MAX_AGE_SECONDS = 604_800;
/** NATS refuses a max_age below the stream's duplicate window (2 minutes by default). */
const MIN_STREAM_MAX_AGE_SECONDS = 120;
/** Upper bound for the override, so it cannot effectively turn the limit off. */
const MAX_STREAM_MAX_AGE_SECONDS = 365 * 86_400;
const NANOS_PER_SECOND = 1_000_000_000;

/**
 * Sprint 71 (BL-019): the stream's max_age. NATS_STREAM_MAX_AGE_SECONDS overrides the 7-day default
 * with a whole number of seconds from 120 to 365 days. Any other value falls back to the default and
 * is reported in `invalid`; there is no setting for "keep forever".
 */
function streamMaxAge(): { seconds: number; nanos: number; invalid?: string } {
  const raw = (process.env.NATS_STREAM_MAX_AGE_SECONDS ?? '').trim();
  const n = Number(raw);
  const valid = raw !== '' && Number.isInteger(n) && n >= MIN_STREAM_MAX_AGE_SECONDS && n <= MAX_STREAM_MAX_AGE_SECONDS;
  const seconds = valid ? n : DEFAULT_STREAM_MAX_AGE_SECONDS;
  // Whole seconds in nanoseconds are multiples of 512, so they stay exact as JS numbers far beyond 365 days.
  return { seconds, nanos: seconds * NANOS_PER_SECOND, ...(raw !== '' && !valid && { invalid: raw }) };
}

/**
 * Sets the stream's max_age. nats.js streams.update() reads the current config and sends all of it
 * back, so a concurrent update by another Bit can make the write fail; for example, a stale copy of
 * allow_msg_ttl=false is refused because that setting cannot be turned off. One retry re-reads the stream.
 */
async function updateStreamMaxAge(jsm: JetStreamManager, fromNanos: number, maxAge: { seconds: number; nanos: number }): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await jsm.streams.update(STREAM_NAME, { max_age: maxAge.nanos });
      break;
    } catch (e: any) {
      if (attempt >= 2) throw e;
      logger.debug('nats.stream.max_age_retry', { stream: STREAM_NAME, error: e?.message || String(e) });
    }
  }
  logger.info('nats.stream.max_age_updated', {
    stream: STREAM_NAME, fromSeconds: fromNanos / NANOS_PER_SECOND, toSeconds: maxAge.seconds,
  });
}

/**
 * Ensures the BITBRAT stream exists for BUS_PREFIX and keeps messages for max_age (BL-019): a new
 * stream is created with it, and an existing stream whose max_age differs is updated (nothing else is
 * changed). NATS deletes older messages as soon as the new max_age applies. Runs once per process; after
 * a failure (logged as a warning, publishing still works) the next publisher or subscriber tries again.
 */
async function ensureStream(jsm: JetStreamManager): Promise<void> {
  const prefix = getPrefix();
  if (!prefix) return;
  const streamName = STREAM_NAME;
  if (ensuredStreams.has(streamName)) return;
  const maxAge = streamMaxAge();
  if (maxAge.invalid !== undefined) {
    logger.warn('nats.stream.max_age_invalid', {
      value: maxAge.invalid, usingSeconds: maxAge.seconds,
      allowed: `whole seconds from ${MIN_STREAM_MAX_AGE_SECONDS} to ${MAX_STREAM_MAX_AGE_SECONDS}`,
    });
  }

  try {
    const subjects = [`${prefix}>`];
    const streams = await jsm.streams.list().next();
    const existing = streams.find((s) => s.config.name === streamName);

    if (!existing) {
      await jsm.streams.add({ name: streamName, subjects, max_age: maxAge.nanos });
      logger.info('nats.stream.created', { stream: streamName, subjects, maxAgeSeconds: maxAge.seconds });
    } else if (existing.config.max_age !== maxAge.nanos) {
      await updateStreamMaxAge(jsm, existing.config.max_age, maxAge);
    } else {
      logger.debug('nats.stream.exists', { stream: streamName, subjects: existing.config.subjects, maxAgeSeconds: maxAge.seconds });
    }
    ensuredStreams.add(streamName);
  } catch (e: any) {
    logger.warn('nats.stream.ensure_failed', { stream: streamName, error: e?.message || String(e) });
  }
}

/** JetStream API error code for a `Nats-TTL` publish to a stream without `allow_msg_ttl` (NATS 2.11+). */
const JS_MESSAGE_TTL_DISABLED = 10166;
/** After a failed attempt to enable message TTL, publishes go out without a TTL for this long before retrying. */
const MSG_TTL_RETRY_MS = 60_000;

/** Per-process state of the stream's `allow_msg_ttl` setting, shared by every publisher. */
const msgTtl: { enabled: boolean; pending?: Promise<boolean>; retryAt: number; warned: boolean } = {
  enabled: false,
  retryAt: 0,
  warned: false,
};

/**
 * Sprint 71 (BL-018): makes sure the stream accepts per-message TTLs (`allow_msg_ttl`, NATS 2.11+).
 * Runs only when a publish asks for a TTL, so streams nobody publishes TTL messages to are untouched.
 * If the setting is off, turns it on with streams.update(), which merges into the current config. The
 * update also writes the stream's max_age (BL-019): update() sends back the whole config it just read,
 * and without this a Bit starting at the same moment as another could put back an old max_age. The
 * server never allows turning allow_msg_ttl off again. Concurrent callers share one attempt. Returns
 * false when the server cannot do it: a server older than 2.11 accepts the update but ignores the
 * field, so the returned config is checked. The caller then publishes without a TTL, and the next
 * attempt waits MSG_TTL_RETRY_MS.
 */
async function ensureMessageTtl(jsm: JetStreamManager): Promise<boolean> {
  if (msgTtl.enabled) return true;
  if (msgTtl.pending) return msgTtl.pending;
  if (Date.now() < msgTtl.retryAt) return false;
  msgTtl.pending = (async () => {
    try {
      if (!getPrefix()) throw new Error('BUS_PREFIX is not set, so there is no managed stream');
      const info = await jsm.streams.info(STREAM_NAME);
      if ((info.config as { allow_msg_ttl?: boolean }).allow_msg_ttl !== true) {
        // nats.js 2.x types predate allow_msg_ttl; the field is passed through to the server as-is.
        const updated = await jsm.streams.update(STREAM_NAME, { allow_msg_ttl: true, max_age: streamMaxAge().nanos } as any);
        if ((updated.config as { allow_msg_ttl?: boolean }).allow_msg_ttl !== true) {
          throw new Error('server ignored allow_msg_ttl (per-message TTL needs NATS 2.11+)');
        }
        logger.info('nats.stream.msg_ttl_enabled', { stream: STREAM_NAME });
      }
      msgTtl.enabled = true;
      msgTtl.warned = false;
      return true;
    } catch (e: any) {
      msgTtl.retryAt = Date.now() + MSG_TTL_RETRY_MS;
      const meta = { stream: STREAM_NAME, error: e?.message || String(e), retryInMs: MSG_TTL_RETRY_MS };
      if (msgTtl.warned) {
        logger.debug('nats.stream.msg_ttl_unavailable', meta);
      } else {
        msgTtl.warned = true;
        logger.warn('nats.stream.msg_ttl_unavailable', { ...meta, effect: 'messages are published without a TTL' });
      }
      return false;
    } finally {
      msgTtl.pending = undefined;
    }
  })();
  return msgTtl.pending;
}

/** A positive TTL in whole seconds (rounded up), or undefined for "no TTL". */
function ttlSecondsOf(options: PublishOptions | undefined): number | undefined {
  const n = Number(options?.ttlSeconds);
  return Number.isFinite(n) && n > 0 ? Math.max(1, Math.ceil(n)) : undefined;
}

function isMessageTtlDisabledError(e: any): boolean {
  return e?.api_error?.err_code === JS_MESSAGE_TTL_DISABLED || /per-message ttl is disabled/i.test(String(e?.message));
}

/** Get BUS_PREFIX if configured. */
function getPrefix(): string {
  return process.env.BUS_PREFIX || '';
}

/** Prepend BUS_PREFIX to a subject if not already present. */
export function withPrefix(subject: string): string {
  const p = getPrefix();
  if (!p) return subject;
  return subject.startsWith(p) ? subject : `${p}${subject}`;
}

/** Publisher implementation for NATS JetStream. */
export class NatsPublisher implements MessagePublisher {
  private connPromise: Promise<NatsConnection>;
  private jsmPromise: Promise<JetStreamManager>;
  private jsPromise: Promise<JetStreamClient>;
  private readonly subject: string;

  constructor(subject: string) {
    this.subject = subject;
    this.connPromise = connect({ servers: process.env.NATS_URL || 'nats://localhost:4222' });
    this.jsmPromise = this.connPromise.then(async (c) => {
      const jsm = await c.jetstreamManager();
      await ensureStream(jsm);
      return jsm;
    });
    this.jsPromise = this.jsmPromise.then(() => this.connPromise).then((c) => c.jetstream());
  }

  /**
   * Serialize payload to JSON and publish to JetStream with optional headers.
   * `options.ttlSeconds` adds a per-message TTL (`Nats-TTL`) once the stream allows it (BL-018).
   */
  async publishJson(data: unknown, attributes: AttributeMap = {}, options?: PublishOptions): Promise<string | null> {
    const js = await this.jsPromise;
    const payload = sc.encode(JSON.stringify(data));
    const subj = withPrefix(this.subject);
    const ttlSeconds = ttlSecondsOf(options);
    const send = async () => {
      // Only send the header once the stream allows it: NATS 2.11+ rejects it otherwise (10166).
      const ttl = ttlSeconds !== undefined && (await ensureMessageTtl(await this.jsmPromise)) ? ttlSeconds : undefined;
      let headers = mapToHeaders(normalizeAttributes(attributes as any));
      if (ttl !== undefined) {
        headers = headers ?? natsHeaders();
        headers.set('Nats-TTL', `${ttl}s`);
      }
      return { pa: await js.publish(subj, payload, { headers }), ttl };
    };
    try {
      logger.debug('message_publisher.publish.start', {
        driver: 'nats',
        subject: subj,
        attrCount: attributes ? Object.keys(attributes).length : 0,
        bytes: payload.byteLength,
        ...(ttlSeconds !== undefined && { ttlSeconds }),
      });
      let sent: Awaited<ReturnType<typeof send>>;
      try {
        sent = await send();
      } catch (e: any) {
        if (ttlSeconds === undefined || !isMessageTtlDisabledError(e)) throw e;
        // The stream no longer allows TTLs (for example it was re-created): check again and resend once.
        logger.warn('nats.stream.msg_ttl_lost', { stream: STREAM_NAME, subject: subj });
        msgTtl.enabled = false;
        msgTtl.retryAt = 0;
        sent = await send();
      }
      const id = sent.pa.seq ? String(sent.pa.seq) : null;
      logger.debug('message_publisher.publish.ok', {
        driver: 'nats', subject: subj, messageId: id, ...(sent.ttl !== undefined && { ttlSeconds: sent.ttl }),
      });
      return id;
    } catch (e: any) {
      logger.error('message_publisher.publish.error', {
        driver: 'nats',
        subject: subj,
        error: e?.message || String(e),
      });
      throw e;
    }
  }

  /** Flush pending data to the server (uses NATS flush). */
  async flush(): Promise<void> {
    try {
      const subj = withPrefix(this.subject);
      logger.debug('message_publisher.flush.start', { driver: 'nats', subject: subj });
      const conn = await this.connPromise;
      await conn.flush();
      logger.debug('message_publisher.flush.ok', { driver: 'nats', subject: subj });
    } catch (e: any) {
      logger.error('message_publisher.flush.error', {
        driver: 'nats',
        subject: withPrefix(this.subject),
        error: e?.message || String(e),
      });
      throw e;
    }
  }
}

/** Subscriber implementation using JetStream durable consumers. */
export class NatsSubscriber implements MessageSubscriber {
  private connPromise: Promise<NatsConnection>;
  private jsPromise: Promise<JetStreamClient>;

  constructor() {
    this.connPromise = connect({ servers: process.env.NATS_URL || 'nats://localhost:4222' });
    this.jsPromise = this.connPromise.then(async (c) => {
      const jsm = await c.jetstreamManager();
      await ensureStream(jsm);
      return c.jetstream();
    });
  }

  async subscribe(subject: string, handler: MessageHandler, options: SubscribeOptions = {}): Promise<UnsubscribeFn> {
    const conn = await this.connPromise;
    const js = await this.jsPromise;
    const subj = withPrefix(subject);
    const queue = options.queue;
    const durable = options.durable || (
      queue 
        ? `${subj.replace(/\./g, '-')}-${queue.replace(/\./g, '-')}-durable`
        : `${subj.replace(/\./g, '-')}-durable`
    );

    const opts = consumerOpts();
    opts.durable(durable);
    opts.manualAck();
    opts.ackExplicit();
    const ackWaitSeconds = getAckWaitSeconds();
    opts.ackWait(ackWaitSeconds * 1000); // milliseconds
    if (options.maxInFlight) opts.maxAckPending(options.maxInFlight);

    // Push consumers require a delivery subject.
    // If a queue group is used, JetStream will distribute messages on that subject among group members.
    opts.deliverTo(createInbox());
    if (queue) opts.queue(queue);

    const sub = await js.subscribe(subj, opts);

    const iterate = (async () => {
      for await (const m of sub) {
        const dataBuf = Buffer.from(m.data);
        const attrs = headersToMap(m.headers);

        // Story 3: Extract redelivery metadata from NATS message info
        const info = (m as any)?.info;
        if (info) {
          attrs['Nats-Msg-Redelivered'] = String(info.redelivered || false);
          attrs['Nats-Delivery-Count'] = String(info.deliveryCount || 1);
          attrs['Nats-Stream-Sequence'] = String(info.streamSequence || 0);
        }

        // Wrap ack/nack to add logging and avoid unhandled errors
        const ack = async () => {
          try {
            m.ack();
            logger.trace?.('message_consumer.ack', { driver: 'nats', subject: subj });
          } catch (e: any) {
            logger.error('message_consumer.ack.error', { driver: 'nats', subject: subj, error: e?.message || String(e) });
          }
        };
        const nack = async () => {
          try {
            m.nak();
            logger.debug('message_consumer.nack', { driver: 'nats', subject: subj });
          } catch (e: any) {
            logger.error('message_consumer.nack.error', { driver: 'nats', subject: subj, error: e?.message || String(e) });
          }
        };
        logger.trace('message_consumer.receive', {
          driver: 'nats',
          subject: subj,
          bytes: dataBuf?.length || 0,
          attrCount: Object.keys(attrs || {}).length,
        });

        // Idempotency dedupe (correlationId+step+attempt, with stream-sequence fallback). Drops a
        // redelivery of the SAME logical message before the handler runs again -> exactly one egress.
        try {
          if (!isDedupeDisabled()) {
            const seq = (m as any)?.seq ?? (m as any)?.info?.streamSequence;
            const key = buildDedupeKey(attrs as any, seq != null ? String(seq) : null);
            if (key && dedupeShouldDrop(key, Date.now())) {
              logger.warn('message_consumer.dedupe.drop', { driver: 'nats', subject: subj, dedupeKey: key, ttlMs: getDedupeTtlMs() });
              try { counters.increment('message_consumer.dedupe.drop'); } catch {}
              await ack();
              continue;
            }
          }
        } catch (e: any) {
          logger.debug('message_consumer.dedupe.error', { subject: subj, error: e?.message || String(e) });
        }

        const started = Date.now();
        // Keep the lease alive while a slow handler runs by periodically resetting the ack-wait timer.
        const workingMs = Math.max(1000, Math.floor((ackWaitSeconds * 1000) / 2));
        const keepAlive = setInterval(() => {
          try { (m as any).working?.(); } catch {}
        }, workingMs);
        try {
          await handler(dataBuf, attrs, { ack, nack });
          logger.trace('message_consumer.process.ok', { driver: 'nats', subject: subj, durationMs: Date.now() - started });
          if ((options.ack || 'auto') === 'auto') await ack();
        } catch (e: any) {
          logger.error('message_consumer.process.error', { driver: 'nats', subject: subj, error: e?.message || String(e), durationMs: Date.now() - started });
          await nack();
        } finally {
          clearInterval(keepAlive);
        }
      }
    })();

    return async () => {
      try { await sub.drain(); } catch {}
    };
  }
}

/** Map AttributeMap to NATS headers (string values only). */
export function mapToHeaders(attrs: AttributeMap | undefined) {
  if (!attrs || Object.keys(attrs).length === 0) return undefined;
  const h = natsHeaders();
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null) continue;
    h.set(k, String(v));
  }
  return h;
}

/** Convert various header shapes from NATS libraries into a plain AttributeMap. */
export function headersToMap(hdrs: any): AttributeMap {
  const out: AttributeMap = {};
  if (!hdrs) return out;
  try {
    if (typeof hdrs.entries === 'function') {
      for (const [k, v] of hdrs.entries()) out[String(k)] = String(v);
      return out;
    }
    if (typeof hdrs.get === 'function' && typeof hdrs.keys === 'function') {
      for (const k of hdrs.keys()) out[String(k)] = String(hdrs.get(k));
      return out;
    }
    if (typeof hdrs.forEach === 'function') {
      hdrs.forEach((v: any, k: any) => (out[String(k)] = String(v)));
      return out;
    }
  } catch {}
  for (const k of Object.keys(hdrs)) out[k] = String(hdrs[k]);
  return out;
}
