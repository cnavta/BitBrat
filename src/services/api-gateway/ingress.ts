import { Logger } from '../../common/logging';
import { PublisherResource } from '../../common/resources/publisher-manager';
import { InternalEventV2, INTERNAL_INGRESS_V1, type IngressPrincipal } from '../../types/events';
import { ANONYMOUS_PRINCIPAL, framePrincipal } from './principal';
import { busAttrsFromEvent } from '../../common/events/attributes';
import { publishPersistenceSnapshot } from '../../common/events/persistence-snapshots';
import { v4 as uuidv4 } from 'uuid';

export interface InboundFrame {
  type: string;
  payload: Record<string, any>;
  metadata?: {
    id?: string;
    timestamp?: string;
  };
}

export interface IngressManagerOptions {
  /**
   * Sprint 72 (D15f): API_GATEWAY_DEV_AUTO_GRANT. When true, event.inject.v2 is allowed for an
   * unauthenticated connection whose permissions carry the dev grant (Sprint 39 local behavior).
   */
  devAutoGrant?: boolean;
}

export class IngressManager {
  constructor(
    private readonly publishers: PublisherResource,
    private readonly logger: Logger,
    private readonly egressDestinationTopic?: string,
    private readonly options: IngressManagerOptions = {},
  ) {}

  /**
   * Processes an incoming message from a WebSocket client.
   * 1. Validates the JSON frame.
   * 2. Enriches with userId.
   * 3. Publishes to internal.ingress.v1.
   *
   * Sprint 39: Added permissions parameter for permission-gated features.
   * Sprint 72 (D15): the gateway-owned principal replaces the bare permissions list. It is stamped on
   * every published event as ingress.principal (injected: false for plain frames, true for
   * event.inject.v2) and can never come from client input.
   *
   * @param userId - Connection (routing/display) id
   * @param data - Raw JSON message data
   * @param principal - Token owner, authenticated flag and the token's permissions
   */
  public async handleMessage(userId: string, data: string, principal: IngressPrincipal = ANONYMOUS_PRINCIPAL): Promise<void> {
    try {
      const frame: InboundFrame = JSON.parse(data);
      if (!frame.type || !frame.payload) {
        throw new Error('Invalid message frame: missing type or payload');
      }

      this.logger.debug('ingress.message_received', { userId, type: frame.type });

      // Sprint 39: Route event.inject.v2 to specialized handler
      if (frame.type === 'event.inject.v2') {
        return await this.handleEventInject(userId, frame, principal);
      }

      // Build InternalEventV2
      let type = frame.type as any;
      
      // Map external chat events to internal platform events if necessary
      if (type === 'chat.message.send') type = 'chat.message.v1';
      
      const event: InternalEventV2 = {
        v: '2',
        type: type,
        correlationId: frame.metadata?.id || uuidv4(),
        traceId: uuidv4(),
        ingress: {
          ingressAt: new Date().toISOString(),
          source: 'api-gateway',
          connector: 'api',
          channel: frame.payload.channel || frame.payload.room,
          principal: framePrincipal(principal, false),
        },
        identity: {
          external: {
            id: userId,
            platform: 'api-gateway',
          }
        },
        egress: { 
          destination: this.egressDestinationTopic || 'api-gateway',
          type: 'chat',
          connector: 'api',
          channel: frame.payload.channel || frame.payload.room
        },
        message: (type === 'chat.message.v1' || type === 'chat.message.send') ? {
          id: frame.metadata?.id || uuidv4(),
          role: 'user',
          text: frame.payload.text,
          rawPlatformPayload: frame.payload
        } : undefined,
        payload: frame.payload,
        routing: {
          stage: 'initial',
          slip: [],
          history: [],
        }
      };

      const publisher = this.publishers.create(INTERNAL_INGRESS_V1);
      const attrs = busAttrsFromEvent(event);

      await publisher.publishJson(event, attrs);
      this.logger.info('ingress.published', { userId, type: event.type, correlationId: event.correlationId });

      // Publish initial snapshot for claim check pattern (Sprint 39 fix)
      try {
        await publishPersistenceSnapshot({
          config: (process.env as any),
          createPublisher: (subject: string) => this.publishers.create(subject),
          logger: this.logger as any,
          kind: 'initial',
          sourceService: 'api-gateway',
          sourceTopic: INTERNAL_INGRESS_V1,
          event,
          changeSummary: 'api gateway ingress',
        });
      } catch (snapshotErr: any) {
        // Fail-open: snapshot publishing failures shouldn't block ingress
        this.logger.warn('ingress.snapshot.publish_error', {
          error: snapshotErr.message,
          correlationId: event.correlationId,
        });
      }

    } catch (err: any) {
      this.logger.error('ingress.error', { userId, error: err.message });
      throw err;
    }
  }

  /**
   * Handles event.inject.v2 frame type - permission-gated event injection.
   *
   * Sprint 39: Allows authenticated dev-tools to inject arbitrary InternalEventV2
   * events with full control over ingress/egress/identity metadata for testing
   * and debugging purposes.
   *
   * SECURITY CRITICAL:
   * - Requires 'event:inject' permission
   * - Rejects anonymous users
   * - Validates event structure
   * - Prevents routing slip manipulation (always initializes to empty)
   * - Gateway-owned fields (v, ingress.principal, routing) always override the client's; every other
   *   client property is published unchanged (Sprint 385)
   * - Audit logs with dual identity (real user + emulated identity)
   *
   * @param userId - Authenticated user ID (NOT 'anonymous')
   * @param frame - InboundFrame with event.inject.v2 type
   * @param principal - Gateway-owned principal (Sprint 72, D15)
   * @throws Error if permission check fails or event invalid
   */
  private async handleEventInject(
    userId: string,
    frame: InboundFrame,
    principal: IngressPrincipal
  ): Promise<void> {
    const permissions = principal.permissions;
    // SECURITY: Check for event:inject permission (Sprint 72: from the token only, or the local dev grant)
    if (!permissions || !permissions.includes('event:inject')) {
      this.logger.warn('ingress.event_inject_denied', {
        userId,
        reason: 'missing_permission',
        requiredPermission: 'event:inject',
        userPermissions: permissions || [],
      });

      throw new Error(
        'Permission denied: event.inject.v2 requires "event:inject" permission. ' +
        'This frame type is restricted to authenticated dev-tools and admin users.'
      );
    }

    // SECURITY: the principal must be authenticated (Sprint 72: checked on the principal, not on the
    // display id, which ?userId= can set). Only the local-only dev auto-grant waives it (D15f).
    if (!principal.authenticated && !this.options.devAutoGrant) {
      this.logger.warn('ingress.event_inject_denied', {
        userId,
        principal: principal.uid,
        reason: 'anonymous_user',
      });

      throw new Error(
        'Permission denied: event.inject.v2 is not available for anonymous connections. ' +
        'Authenticate with a Bearer token that has "event:inject" permission.'
      );
    }

    // Validate payload structure
    if (!frame.payload.event) {
      throw new Error(
        'Invalid event.inject.v2 frame: payload.event is required. ' +
        'Expected structure: { type: "event.inject.v2", payload: { event: InternalEventV2 } }'
      );
    }

    // The client's event is copied below, so anything but a plain object would publish garbage fields.
    if (typeof frame.payload.event !== 'object' || Array.isArray(frame.payload.event)) {
      throw new Error('Invalid event.inject.v2 frame: payload.event must be an object (InternalEventV2)');
    }

    // Extract pre-built event from payload
    const partialEvent: Partial<InternalEventV2> = frame.payload.event;

    // SECURITY: Validate connector if provided (prevent malicious connector forgery)
    const providedConnector = partialEvent.ingress?.connector;
    if (providedConnector) {
      const allowedConnectors = ['api', 'discord', 'twitch', 'twilio', 'slack'];
      if (!allowedConnectors.includes(providedConnector)) {
        this.logger.warn('ingress.event_inject_denied', {
          userId,
          reason: 'invalid_connector',
          providedConnector,
          allowedConnectors,
        });

        throw new Error(
          `Invalid connector: "${providedConnector}". Allowed connectors: ${allowedConnectors.join(', ')}`
        );
      }
    }

    // Merge with defaults (preserving provided values where present)
    const now = new Date().toISOString();
    const correlationId = partialEvent.correlationId || frame.metadata?.id || uuidv4();

    // Sprint 385: start from the client's event so every property it sent (externalEvent.rawPayload, qos,
    // metadata, errors, unknown fields) is retained, then apply defaults and the gateway-owned fields.
    const event: InternalEventV2 = {
      ...partialEvent,

      // Gateway-owned: always the envelope version this gateway publishes
      v: '2',
      type: partialEvent.type || 'chat.message.v1',
      correlationId,
      traceId: partialEvent.traceId || uuidv4(),

      // Ingress: Use provided values or defaults
      ingress: {
        ...partialEvent.ingress,
        ingressAt: partialEvent.ingress?.ingressAt || now,
        source: partialEvent.ingress?.source || 'api-gateway',
        connector: partialEvent.ingress?.connector || 'api',
        // SECURITY (Sprint 72, D15): always the gateway's principal; a client-supplied one is ignored.
        principal: framePrincipal(principal, true),
      },

      // Identity: Use provided values or defaults
      identity: partialEvent.identity || {
        external: {
          id: userId,
          platform: 'api-gateway',
        }
      },

      // Egress: Use provided values or defaults
      egress: partialEvent.egress || {
        destination: this.egressDestinationTopic || 'api-gateway',
        type: 'chat',
        connector: 'api',
      },

      // Annotations: Use provided annotations or empty array
      annotations: partialEvent.annotations || [],

      // SECURITY: ALWAYS initialize routing slip to prevent manipulation
      // This ensures event-router controls routing, not the client
      routing: {
        stage: 'initial',
        slip: [],
        history: [],
      }
    };

    // Audit log: Capture both real identity (userId) and emulated identity
    this.logger.info('ingress.event_inject', {
      realUserId: userId,
      principal: principal.uid,
      emulatedIdentity: event.identity?.external?.id,
      emulatedPlatform: event.identity?.external?.platform,
      emulatedConnector: event.ingress.connector,
      type: event.type,
      correlationId: event.correlationId,
      permissions,
    });

    // Publish to internal.ingress.v1
    const publisher = this.publishers.create(INTERNAL_INGRESS_V1);
    const attrs = busAttrsFromEvent(event);

    await publisher.publishJson(event, attrs);

    this.logger.info('ingress.event_inject.published', {
      userId,
      type: event.type,
      correlationId: event.correlationId,
      connector: event.ingress.connector,
    });

    // Publish initial snapshot for claim check pattern (Sprint 39 fix)
    try {
      await publishPersistenceSnapshot({
        config: (process.env as any),
        createPublisher: (subject: string) => this.publishers.create(subject),
        logger: this.logger as any,
        kind: 'initial',
        sourceService: 'api-gateway',
        sourceTopic: INTERNAL_INGRESS_V1,
        event,
        changeSummary: 'api gateway event injection',
      });
    } catch (snapshotErr: any) {
      // Fail-open: snapshot publishing failures shouldn't block ingress
      this.logger.warn('ingress.event_inject.snapshot.publish_error', {
        error: snapshotErr.message,
        correlationId: event.correlationId,
      });
    }
  }
}
