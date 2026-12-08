import { Bit } from '../common/base-server';
import { Express } from 'express';
import type { InternalEventV2, RoutingStep, CandidateV1, AnnotationV1 } from '../types/events';
import { processEvent } from '../services/llm-bot/processor';
import { ToolRegistry } from '../services/llm-bot/tools/registry';
import { applyProfiles, EventingProfile, LlmProfile, McpClientProfile, McpClientCapability } from '../common/profiles';
import { createGetBotStatusTool, createListAvailableToolsTool } from '../services/llm-bot/tools/internal-tools';
import { createGetCurrentTimeTool } from '../services/llm-bot/tools/basic-tools';
import { createAdventureNarratorTool } from '../services/llm-bot/tools/adventure-tools';
import { createPersonalityStore, type IPersonalityStore } from '../services/llm-bot/personality-store';
import { randomUUID } from 'crypto';
import { features, FF_TOOL_LIFECYCLE_EVENTS } from '../common/feature-flags';
import { wireToolListRefresh } from '../services/llm-bot/tool-refresh';
import { readNumericSetting } from '../common/tool-lifecycle-config';
import { LLM_TOOL_COUNT_WARN, ToolListWarner } from '../common/tool-count-warning';

// ---- Minimal helper exports retained for backward compatibility with existing tests ----

/** Extract first prompt string from annotations or legacy shapes; returns trimmed or null */
export function extractPrompt(evt: InternalEventV2 | any): string | null {
  const anns = (evt && (evt.annotations as any)) || undefined;
  if (Array.isArray(anns)) {
    const hit = anns.find((a) => a && (a.kind === 'prompt' || a.kind === 'instruction') && (a.value || a.payload?.text));
    if (hit) return String(hit.value || hit.payload?.text || '').trim() || null;
  } else if (anns && typeof anns === 'object') {
    if (anns.prompt) return String(anns.prompt).trim() || null;
  }
  return null;
}

/** Mark the first PENDING routing step as ERROR with provided code/message; returns mutated event */
export function markCurrentStepError(evt: InternalEventV2, code: string, message?: string): InternalEventV2 {
  const slip = Array.isArray(evt.routing?.slip) ? (evt.routing.slip as RoutingStep[]) : [];
  const idx = slip.findIndex((s) => s && s.status === 'PENDING');
  if (idx >= 0) {
    const step = slip[idx];
    step.status = 'ERROR';
    step.error = { code, message: message || '', retryable: false };
    step.endedAt = new Date().toISOString();
  }
  return evt;
}

/** Simple deterministic idempotency key for a prompt + correlationId */
export function computeIdempotency(prompt: string, correlationId?: string): string {
  const base = `${correlationId || ''}|${prompt || ''}`;
  let h = 2166136261 >>> 0; // FNV-1a
  for (let i = 0; i < base.length; i++) {
    h ^= base.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return `h${h.toString(16)}`;
}

/** Append assistant text candidate to event */
export function appendAssistantCandidate(evt: InternalEventV2, text: string, model?: string): void {
  if (!Array.isArray(evt.candidates)) evt.candidates = [];
  const unwrapped = (() => {
    let t = String(text ?? '').trim();
    if (!t) return t;
    const pairs: Array<[string, string]> = [["\"", "\""], ["'", "'"], ["“", "”"], ["‘", "’"], ["`", "`"]];
    let changed = true;
    let guard = 0;
    while (changed && guard < 2) {
      changed = false;
      for (const [o, c] of pairs) {
        if (t.length >= 2 && t.startsWith(o) && t.endsWith(c)) {
          t = t.slice(o.length, t.length - c.length).trim();
          changed = true;
          break;
        }
      }
      guard++;
    }
    return t;
  })();
  const candidate: CandidateV1 = {
    id: 'cand-' + (evt.correlationId || Date.now().toString(36)),
    kind: 'text',
    source: 'llm-bot',
    createdAt: new Date().toISOString(),
    status: 'proposed',
    priority: 10,
    text: unwrapped,
    reason: model ? `model:${model}` : 'llm-bot.basic',
  };
  evt.candidates.push(candidate);
}

// Legacy handleLlmEvent removed in BL-160-001. Use processEvent instead.

class LlmBotServer extends Bit {
  // Bit model (sprint-324, Phase 2): the MCP-client stack (manager + registry + gateway/registry-watcher
  // choreography) is now provided by McpClientProfile and exposed as `this.mcpClient`. The shared tool
  // registry lives there too, so the manager (tool registration) and the processor (tool execution loop)
  // operate on the same instance.
  private get mcp(): McpClientCapability { return (this as any).mcpClient as McpClientCapability; }
  private get registry() { return this.mcp.registry; }
  private get mcpManager() { return this.mcp.manager; }

  // Sprint 344: PersonalityStore abstraction for PostgreSQL migration
  private personalityStore?: IPersonalityStore;

  // Sprint 74 (BL-012): created at startup, so an invalid LLM_TOOL_COUNT_WARN is reported once.
  private toolCountWarner?: ToolListWarner;

  // Provide sensible defaults via BaseServer CONFIG_DEFAULTS so getConfig() can honor them
  protected static CONFIG_DEFAULTS: Record<string, any> = {
    SERVICE_NAME: 'llm-bot',
    PORT: 3000,
    OPENAI_MODEL: 'gpt-4.1-mini',
    OPENAI_TIMEOUT_MS: 75000,
    // Short-term, in-run memory bounds
    LLM_BOT_MEMORY_MAX_MESSAGES: 8,
    LLM_BOT_MEMORY_MAX_CHARS: 8000,
    // Behavioral control rollout defaults
    LLM_BOT_BEHAVIORAL_GUIDANCE_ENABLED: true,
    LLM_BOT_BEHAVIORAL_TOOL_FILTER_ENABLED: true,
    LLM_BOT_BEHAVIORAL_GATING_ENABLED: true,
    LLM_BOT_RISK_RESPONSE_MODE: 'refuse',
    LLM_BOT_TONE_STYLE_ENABLED: true,
    // Personalities system defaults
    PERSONALITY_ENABLED: true,
    PERSONALITY_MAX_ANNOTATIONS: 3,
    PERSONALITY_MAX_CHARS: 4000,
    PERSONALITY_CACHE_TTL_MS: 300000, // 5 minutes
    PERSONALITY_COLLECTION: 'personalities',
    PERSONALITY_LOG_PREVIEW_CHARS: 160,
    PERSONALITY_COMPOSE_MODE: 'append',
    // User context defaults (Phase 2)
    USER_CONTEXT_ENABLED: true,
    USER_CONTEXT_INJECTION_MODE: 'append',
    USER_CONTEXT_CACHE_TTL_MS: 300000,
    USER_CONTEXT_ROLES_PATH: '/configs/bot/roles',
    USER_CONTEXT_DESCRIPTION_ENABLED: true,
  };
  constructor() {
    // Use a stable service name; env can override via logging/config elsewhere if needed
    super({ serviceName: 'llm-bot' });
    this.setupApp(this.getApp() as any, this.getConfig() as any);
  }

  async start(port: number) {
    // Sprint 61 T7.1: Log tool provider selection
    const useToolOrchestrator = process.env.ENABLE_TOOL_ORCHESTRATOR === 'true';
    const toolProvider = useToolOrchestrator ? 'tool-orchestrator' : 'tool-gateway';
    this.getLogger().info('llm_bot.tool_provider_configured', {
      provider: toolProvider,
      enabled: useToolOrchestrator,
      message: `Tool execution will use ${toolProvider}`,
    });

    // Sprint 344: Initialize PersonalityStore from documentStore or firestore resource
    try {
      const documentStore = this.getResource<any>('documentStore');
      const firestore = this.getResource<any>('firestore');
      const backend = documentStore || firestore;

      if (backend) {
        this.personalityStore = createPersonalityStore(backend, 'personalities');
        this.getLogger().info('llm_bot.personality_store.initialized', {
          backend: documentStore ? 'postgres' : 'firestore'
        });
      } else {
        this.getLogger().warn('llm_bot.personality_store.unavailable', {
          message: 'No documentStore or firestore resource available. Personality resolution will use Firestore fallback.'
        });
      }
    } catch (error: any) {
      this.getLogger().error('llm_bot.personality_store.init_error', {
        error: error.message,
        message: 'PersonalityStore initialization failed. Falling back to legacy Firestore lookup.'
      });
    }

    // Register internal tools into the profile-provided shared registry before super.start() runs the
    // McpClientProfile startup hook (gateway connect / registry watcher), preserving the prior ordering.
    this.registry.registerTool(createGetBotStatusTool(this.mcpManager));
    this.registry.registerTool(createListAvailableToolsTool(this.registry));
    this.registry.registerTool(createGetCurrentTimeTool());
    this.registry.registerTool(createAdventureNarratorTool());

    // Bit model: the MCP-client connect choreography and teardown are owned by McpClientProfile
    // (registered as Bit start/shutdown hooks), so no hand-rolled connection/shutdown code remains here.
    return super.start(port);
  }

  private async setupApp(app: Express, _cfg: any) {
    this.toolCountWarner = new ToolListWarner(readNumericSetting(LLM_TOOL_COUNT_WARN, process.env, this.getLogger()));

    app.get('/_debug/mcp', (req, res) => {
      const stats = this.mcpManager.getStats();
      res.json({
        servers: stats.getAllServerStats(),
        tools: stats.getAllToolStats(),
        registry: {
          totalTools: Object.keys(this.registry.getTools()).length
        }
      });
    });

    await this.onMessage<InternalEventV2>('internal.llmbot.v1', async (data, attributes, ctx) => {
      try {
        const logger = this.getLogger();
        logger.info('llm_bot.received', { attributes });
        logger.debug('llm_bot.received.annotations', {annotations:data.annotations});

        // Sprint 377: Add operation_context annotation for long-running task feedback
        // This helps the feedback middleware generate contextual progress messages
        if (!data.annotations) data.annotations = [];

        // Check if this is a progress event (skip operation_context for those)
        const isProgressEvent = data.type === 'chat.progress.v1';

        if (!isProgressEvent) {
          const operationContextAnnotation: AnnotationV1 = {
            kind: 'operation_context',
            value: JSON.stringify({
              operation: 'llm_request',
              originalMessage: data.message?.text || '',
              eventType: data.type,
              startedAt: Date.now(),
            }),
            source: 'llm-bot',
            id: randomUUID(),
            createdAt: new Date().toISOString(),
          };
          data.annotations.push(operationContextAnnotation);
          logger.debug('llm_bot.operation_context.added', {
            correlationId: data.correlationId,
            operation: 'llm_request',
          });

          // Sprint 36: Start progress tracking BEFORE processing
          const feedbackMiddleware = this.getResource<any>('feedbackMiddleware');
          if (feedbackMiddleware && typeof feedbackMiddleware.startTracking === 'function') {
            try {
              await feedbackMiddleware.startTracking(data);
              logger.debug('llm_bot.progress_tracking_started', {
                correlationId: data.correlationId,
              });
            } catch (err) {
              logger.warn('llm_bot.progress_tracking_failed', {
                correlationId: data.correlationId,
                error: err instanceof Error ? err.message : String(err),
              });
              // Continue processing - progress tracking failure should not block operation
            }
          }
        }

        // Create a child span for processing for better trace visibility
        const tracer = (this as any).getTracer?.();
        if (tracer && typeof tracer.startActiveSpan === 'function') {
          await tracer.startActiveSpan('process-llm-request', async (span: any) => {
            try {
              // Preferred: LLM processor
              logger.debug('llm_bot.processing');
              const status = await processEvent(this, data as InternalEventV2, {
                registry: this.registry,
                personalityStore: this.personalityStore,
                documentStore: this.getResource<any>('documentStore'),
                toolCountWarner: this.toolCountWarner,
              });
              
              // If status is OK but no candidates were generated, we might want to log it
              if (status === 'OK' && (!data.candidates || data.candidates.length === 0)) {
                logger.warn('llm_bot.processed.no_candidates', { correlationId: data.correlationId });
                // We still call next() which will fall back to egress, but now selection logic returns null
              }

              await (this as any).next?.(data as InternalEventV2, status);
              logger.info('llm_bot.processed', {correlationId: (data as any)?.correlationId, status});
            } catch (e) {
              logger.error('llm_bot.process_error', { error: e });
              throw e;
            } finally {
              span.end();
            }
          });
        }
      } finally {
        await ctx.ack();
      }
    }, {
      // Sprint 1: Enable distributed idempotency for LLM processing
      // TTL: 300s (5 minutes - covers deploy windows and LLM request processing)
      idempotency: {
        enabled: true,
        ttlSeconds: 300,
      },
    });

    // Sprint 72 (BL-013, D14): re-list tools when tool-orchestrator publishes tool lifecycle events v2,
    // so imported or removed tools reach the LLM without a restart (debounced, keeps the list on failure).
    const refresher = await wireToolListRefresh({
      enabled: features.enabled(FF_TOOL_LIFECYCLE_EVENTS),
      onMessage: (cfg, handler) => this.onMessage(cfg, handler as any),
      refresh: () => this.mcp.refreshTools(),
      logger: this.getLogger() as any,
    });
    if (refresher) this.onShutdown(async () => { refresher.stop(); });
  }
}

// Bit model (sprint-324, Phase 2): compose the capability profiles over the llm-bot Bit. EventingProfile
// + LlmProfile (bit.llm.* admin tools + provider/prompt scaffolding) + McpClientProfile (the gateway/
// registry-watcher dance, with the per-instance ToolRegistry as the shared registry). The declared
// architecture.yaml `profile: llm` is enforced against the applied LlmProfile at Bit bootstrap.
applyProfiles(LlmBotServer, [
  EventingProfile,
  LlmProfile,
  McpClientProfile({ createRegistry: () => new ToolRegistry() }),
]);

export function createApp() {
  const server = new LlmBotServer();
  return server.getApp();
}

if (require.main === module) {
  Bit.ensureRequiredEnv('llm-bot');
  const server = new LlmBotServer();
  // Prefer SERVICE_PORT when provided, otherwise PORT, with default from CONFIG_DEFAULTS
  let port = server.getConfig<number>('SERVICE_PORT', { required: false, parser: (s) => parseInt(String(s), 10) });
  if (!(typeof port === 'number' && isFinite(port))) {
    port = server.getConfig<number>('PORT', { default: 3000, parser: (s) => parseInt(String(s), 10) });
  }
  void server.start(port);
}
