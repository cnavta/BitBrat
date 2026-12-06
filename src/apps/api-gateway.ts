import { Request, Response } from 'express';
import { Bit } from '../common/base-server';
import { WebSocketServer, WebSocket } from 'ws';
import http from 'http';
import { Firestore } from 'firebase-admin/firestore';
import { AuthService } from '../services/api-gateway/auth';
import type { IDocumentStore } from '../common/persistence/interfaces';
import { IngressManager } from '../services/api-gateway/ingress';
import { resolveConnection, ANONYMOUS_PRINCIPAL } from '../services/api-gateway/principal';
import { buildErrorFrame } from '../services/api-gateway/error-frame';
import { EgressManager, EgressResult } from '../services/api-gateway/egress';
import { VariableResolver } from '../services/api-gateway/utils/variable-resolver';
import { FormatterRegistry } from '../services/api-gateway/utils/formatters';
import { WebhookManager } from '../services/api-gateway/webhook-manager';
import { PublisherResource } from '../common/resources/publisher-manager';
import { InternalEventV2, INTERNAL_EGRESS_V1, INTERNAL_DEADLETTER_V1, type IngressPrincipal } from '../types/events';
import { buildDlqEvent } from '../services/routing/dlq';
import { publishPersistenceSnapshot } from '../common/events/persistence-snapshots';

/**
 * ApiGatewayServer
 * WebSocket gateway for the BitBrat Platform.
 */
export class ApiGatewayServer extends Bit {
  /**
   * Sprint 72 (BL-019, D15f): API_GATEWAY_DEV_AUTO_GRANT=true (set only in env/local/api-gateway.yaml)
   * restores the Sprint 39 brat-dev-mcp:/dev-tools: -> event:inject grant for local and agent-dev.
   * Read with a default; deliberately not an architecture.yaml env key. Never grants mcp:import.
   */
  private get devAutoGrant(): boolean {
    return process.env.API_GATEWAY_DEV_AUTO_GRANT === 'true';
  }

  private wss: WebSocketServer | undefined;
  private httpServer: http.Server | undefined;
  private authService: AuthService | undefined;
  private ingressManager: IngressManager | undefined;
  private egressManager: EgressManager | undefined;

  // Track connections by user_id for egress routing
  private userConnections: Map<string, Set<WebSocket>> = new Map();

  constructor() {
    super({ mcpExposure: 'platform+domain' });
    this.setupRoutes();
  }

  private setupRoutes() {
    this.onHTTPRequest('/health', (_req: Request, res: Response) => {
      res.status(200).json({ status: 'ok', service: 'api-gateway', timestamp: new Date().toISOString() });
    });
  }

  private async publishFinalize(event: InternalEventV2, status: 'SENT' | 'FAILED', destination: string, error?: { code: string; message?: string }) {
    try {
      const publisher = this.getResource<PublisherResource>('publisher');
      if (!publisher) return;

      const deliveredAt = new Date().toISOString();
      await publishPersistenceSnapshot({
        config: this.getConfig?.() as any,
        createPublisher: (subject: string) => publisher.create(subject),
        logger: this.getLogger() as any,
        kind: 'final',
        sourceService: 'api-gateway',
        sourceTopic: destination,
        event,
        capturedAt: deliveredAt,
        idempotencyKey: `${event.correlationId}:final:api-gateway:${destination}:${status}`,
        changeSummary: status === 'SENT' ? 'api gateway delivery success' : 'api gateway delivery failure',
        delivery: {
          destination,
          deliveredAt,
          status,
          error: error ? { code: error.code, message: error.message } : undefined,
        },
      });
    } catch (err: any) {
      this.getLogger().warn('api_gateway.snapshot.publish_error', { error: err.message, correlationId: event.correlationId });
    }
  }

  /**
   * Overrides start to also initialize WebSocket server
   */
  public async start(port: number, host = '0.0.0.0'): Promise<void> {
    // initializeResources is private in BaseServer, but called by constructor if not overridden.
    // However, BaseServer constructor calls this.initializeResources().
    // Let's check McpServer constructor.
    
    // In our case, we want to ensure resources are ready.
    // BaseServer.start doesn't call initializeResources, it assumes they are ready from constructor.
    // But BaseServer constructor calls it.

    // Get persistence backend based on PERSISTENCE_DRIVER
    const persistenceDriver = process.env.PERSISTENCE_DRIVER || 'postgres';
    let persistenceBackend: IDocumentStore | Firestore;
    let pool: any = undefined; // pg.Pool for Sprint 39 permissions support

    if (persistenceDriver === 'postgres' || persistenceDriver === 'postgresql') {
      const documentStore = this.getResource<IDocumentStore>('documentStore');
      if (!documentStore) {
        this.getLogger().error('api_gateway.document_store_not_found');
        throw new Error('DocumentStore resource required for PostgreSQL persistence');
      }
      persistenceBackend = documentStore;

      // Extract pool from PostgresDocumentStore for Sprint 39 permissions
      if ((documentStore as any).pool) {
        pool = (documentStore as any).pool;
        this.getLogger().info('api_gateway.using_postgres_with_pool');
      }

      this.getLogger().info('api_gateway.using_postgres_persistence');
    } else if (persistenceDriver === 'firestore') {
      const firestore = this.getResource<Firestore>('firestore');
      if (!firestore) {
        this.getLogger().error('api_gateway.firestore_not_found');
        throw new Error('Firestore resource required for Firestore persistence');
      }
      persistenceBackend = firestore;
      this.getLogger().info('api_gateway.using_firestore_persistence');
    } else {
      throw new Error(`Unknown PERSISTENCE_DRIVER: ${persistenceDriver}`);
    }

    const publisher = this.getResource<PublisherResource>('publisher');
    if (!publisher) {
      this.getLogger().error('api_gateway.publisher_not_found');
      throw new Error('Publisher resource required');
    }

    this.authService = new AuthService(persistenceBackend, this.getLogger(), pool);

    const resolver = new VariableResolver();
    const formatterRegistry = new FormatterRegistry();
    const webhookManager = new WebhookManager(resolver, formatterRegistry, this.getLogger(), publisher);

    // Subscribe to instance-specific egress topic
    const instanceId = process.env.K_REVISION || process.env.EGRESS_INSTANCE_ID || process.env.HOSTNAME || 'local';
    const egressTopic = `internal.api.egress.v1.${instanceId}`;

    this.ingressManager = new IngressManager(publisher, this.getLogger(), egressTopic, { devAutoGrant: this.devAutoGrant });
    this.egressManager = new EgressManager(this.userConnections, this.getLogger(), webhookManager);

    this.httpServer = http.createServer(this.getApp());
    
    this.wss = new WebSocketServer({ 
      noServer: true, // We will handle upgrade manually for auth
      path: '/ws/v1'
    });

    await this.onMessage<InternalEventV2>(egressTopic, async (evt, attributes, ctx) => {
      const result = await this.egressManager?.handleEgressEvent(evt);
      if (result === EgressResult.DELIVERED) {
        await this.publishFinalize(evt, 'SENT', egressTopic);
      } else if (result === EgressResult.FAILED) {
        await this.publishFinalize(evt, 'FAILED', egressTopic, { code: 'EGR_FAILED', message: 'Delivery failed' });
      }
      await ctx.ack();
    });

    // Subscribe to generic egress topic (broadcast to all instances)
    await this.onMessage<InternalEventV2>({ 
      destination: INTERNAL_EGRESS_V1, 
      queue: `api-gateway.${instanceId}` 
    }, async (evt, attributes, ctx) => {
      const result = await this.egressManager?.handleEgressEvent(evt);
      if (result === EgressResult.DELIVERED) {
        await this.publishFinalize(evt, 'SENT', INTERNAL_EGRESS_V1);
      } else if (result === EgressResult.FAILED) {
        await this.publishFinalize(evt, 'FAILED', INTERNAL_EGRESS_V1, { code: 'EGR_FAILED', message: 'Delivery failed' });
        const dlqEvent = buildDlqEvent({
          source: `api-gateway.${instanceId}`,
          original: evt,
          reason: 'websocket_delivery_failed'
        });
        await publisher.create(INTERNAL_DEADLETTER_V1).publishJson(dlqEvent);
      }
      await ctx.ack();
    });

    this.httpServer.on('upgrade', async (request, socket, head) => {
      const pathname = new URL(request.url || '', `http://${request.headers.host}`).pathname;

      if (pathname === '/ws/v1') {
        const authHeader = request.headers['authorization'];
        let token: string | undefined;

        if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
          token = authHeader.substring(7);
        }

        // Sprint 72 (BL-019, D15): the principal (token owner + the token's own permissions) is separate
        // from the connection's routing/display id. ?userId= sets only the latter.
        const url = new URL(request.url || '', `http://${request.headers.host}`);
        const resolution = await resolveConnection({
          token,
          requestedUserId: url.searchParams.get('userId'),
          allowAnonymous: process.env.API_GATEWAY_ALLOW_ANONYMOUS_WS === 'true',
          devAutoGrant: this.devAutoGrant,
          authenticate: async (t) => (await this.authService?.authenticate(t)) ?? null,
        });

        if (!resolution) {
          this.getLogger().warn('api_gateway.auth.unauthorized', {
            remoteAddress: request.socket.remoteAddress,
            hasToken: !!token
          });
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }

        const { connectionUserId, principal } = resolution;
        this.getLogger().info('api_gateway.auth.connection_resolved', {
          connectionUserId,
          principal: principal.uid,
          authenticated: principal.authenticated,
          permissions: principal.permissions,
          devAutoGrant: this.devAutoGrant,
          remoteAddress: request.socket.remoteAddress,
        });

        this.wss?.handleUpgrade(request, socket, head, (ws) => {
          this.wss?.emit('connection', ws, request, connectionUserId, principal);
        });
      } else {
        socket.destroy();
      }
    });

    this.wss.on('connection', (ws: WebSocket, _req: http.IncomingMessage, userId: string, principal: IngressPrincipal = ANONYMOUS_PRINCIPAL) => {
      const permissions = principal.permissions;
      this.getLogger().info('api_gateway.ws.connected', { userId, principal: principal.uid, authenticated: principal.authenticated, permissions });

      // Register connection
      if (!this.userConnections.has(userId)) {
        this.userConnections.set(userId, new Set());
      }
      this.userConnections.get(userId)?.add(ws);

      // Send connection ready
      ws.send(JSON.stringify({
        type: 'connection.ready',
        payload: { user_id: userId, permissions },
        metadata: { timestamp: new Date().toISOString() }
      }));

      ws.on('message', async (data) => {
        let frameId: string | undefined;
        try {
          const frame = JSON.parse(data.toString());
          if (typeof frame?.metadata?.id === 'string') frameId = frame.metadata.id;
          if (frame.type === 'heartbeat') {
            return;
          }
          // Sprint 72 (D15): the gateway-owned principal goes with every frame.
          await this.ingressManager?.handleMessage(userId, data.toString(), principal);
        } catch (err: any) {
          this.getLogger().error('api_gateway.ingress.message_error', { userId, correlationId: frameId, error: err.message });
          // Sprint 72 (D15e): echo the frame id so the client can fail the matching request at once.
          ws.send(JSON.stringify(buildErrorFrame(err.message, frameId)));
        }
      });

      ws.on('close', () => {
        this.getLogger().info('api_gateway.ws.disconnected', { userId });
        const userConns = this.userConnections.get(userId);
        if (userConns) {
          userConns.delete(ws);
          if (userConns.size === 0) {
            this.userConnections.delete(userId);
          }
        }
      });

      ws.on('error', (err) => {
        this.getLogger().error('api_gateway.ws.error', { userId, error: err.message });
      });
    });

    return new Promise((resolve) => {
      this.getApp().locals.port = port;
      this.httpServer?.listen(port, host, async () => {
        this.getLogger().info('api_gateway.started', { port, host, path: '/ws/v1', egressTopic });
        await this.publishRegistration();
        // Sprint 70: start() is overridden (super.start() is never called), so announce explicitly.
        await this.publishLifecycleStarted();
        resolve();
      });
    });
  }

  public async close(reason: string = 'manual'): Promise<void> {
    this.getLogger().info('api_gateway.closing', { reason });
    
    if (this.wss) {
      this.wss.close();
    }
    
    if (this.httpServer) {
      await new Promise<void>((resolve) => {
        this.httpServer?.close(() => resolve());
      });
    }

    await super.close(reason);
  }
}

if (require.main === module) {
  const server = new ApiGatewayServer();
  const port = parseInt(process.env.SERVICE_PORT || process.env.PORT || '3000', 10);
  server.start(port).catch((err) => {
    console.error('Failed to start api-gateway:', err);
    process.exit(1);
  });
}
