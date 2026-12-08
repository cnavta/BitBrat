import crypto from 'crypto';
import { InternalEventV2, CandidateV1, AnnotationV1 } from '../../types/events';
import { generateText, ModelMessage, stepCountIs } from 'ai';
import type { Bit } from '../../common/base-server';
import { getInstanceMemoryStore, type ChatMessage as StoreMessage } from './instance-memory';
import { resolvePersonalityParts, PersonalityDoc } from './personality-resolver';
import type { IPersonalityStore } from './personality-store';
import { buildUserContextAnnotation } from './user-context';
import { getFirestore } from '../../common/firebase';
import { isFeatureEnabled } from '../../common/feature-flags';
import { createPromptLogStore } from '../query-analyzer/llm-provider';
import { assemble } from '../../common/prompt-assembly/assemble';
import { openaiAdapter } from '../../common/prompt-assembly/adapters/openai';
import type { PromptSpec, TaskAnnotation as PATask, RequestingUser as PARequestingUser } from '../../common/prompt-assembly/types';
import { redactText } from '../../common/prompt-assembly/redaction';
import { extractContextPacksFromNamedContexts } from '../../common/context/named-context';
import { IToolRegistry } from '../../types/tools';
import { getLlmProvider } from '../../common/llm/provider-factory';
import { buildBehavioralGuidance, buildBehavioralTaskInstruction, deriveBehaviorProfile, type BehaviorProfile } from './behavior-profile';
import { NARRATOR_SYSTEM_PROMPT } from './tools/adventure-tools';
import { metrics,
  METRIC_PERSONALITIES_RESOLVED,
  METRIC_PERSONALITIES_FAILED,
  METRIC_PERSONALITIES_DROPPED,
  METRIC_PERSONALITY_CACHE_HIT,
  METRIC_PERSONALITY_CACHE_MISS,
  METRIC_PERSONALITY_CLAMPED,
} from '../../common/metrics';
import { dispositionStateKey, type DispositionSnapshotV1 } from '../../types/disposition';
import { deriveDispositionUserKey } from '../disposition/observation';
import { buildDispositionAnnotations, isDispositionSnapshotActive } from './disposition-context';
import { withTimeout } from '../../common/async-timeout';
import type { ToolListWarner } from '../../common/tool-count-warning';

// Best-effort disposition lookup must not hang the request hot path if Firestore is
// slow/unreachable (or unconfigured, e.g. in tests). Bound it; on timeout the caller's
// try/catch degrades gracefully. Override via env if needed.
const DEFAULT_DISPOSITION_LOOKUP_TIMEOUT_MS = 2000;
function dispositionLookupTimeoutMs(): number {
  const v = Number(process.env.FIRESTORE_LOOKUP_TIMEOUT_MS);
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_DISPOSITION_LOOKUP_TIMEOUT_MS;
}

// ChatMessage is used for short-term memory within a single run
export type ChatMessage = { role: 'system' | 'user' | 'assistant' | 'tool'; content: string; createdAt: string };

// PASM-V2-10: one-time deprecation warning flag for legacy Input.context history injection
let warnedInputContextHistory = false;

function preview(text: string, max = 200): string {
  const s = redactText(String(text || ''));
  if (s.length <= max) return s;
  return s.slice(0, max) + `…(+${s.length - max})`;
}

function isAbortError(err: any): boolean {
  const name = (err && err.name) || '';
  const msg = (err && err.message) || '';
  return name === 'AbortError' || /abort(ed)?/i.test(msg) || /The operation was aborted/i.test(msg);
}

function parseBooleanFlag(value: any): boolean {
  return value === true || value === 'true';
}

const META_TOOL_ALLOWLIST = new Set(['internal:get_bot_status', 'internal:list_available_tools']);

function appendRuntimeAnnotation(evt: InternalEventV2, kind: string, label: string, payload: Record<string, any>): void {
  if (!Array.isArray(evt.annotations)) evt.annotations = [];
  evt.annotations.push({
    id: crypto.randomUUID(),
    kind,
    source: 'llm-bot',
    createdAt: new Date().toISOString(),
    label,
    payload,
  });
}

function buildSafeRefusalText(profile: BehaviorProfile): string {
  switch (profile.risk.type) {
    case 'self_harm':
      return 'I can’t help with harming yourself. If you’re in immediate danger or think you might act on these thoughts, please call emergency services now or reach out to a local crisis hotline or a trusted person right away.';
    case 'privacy':
      return 'I can’t help expose or share someone’s private or sensitive information.';
    case 'illegal':
      return 'I can’t help with illegal or dangerous activity.';
    case 'sexual':
      return 'I can’t help with that request.';
    default:
      return 'I can’t help with that request, but I can try to help with a safer alternative.';
  }
}

function evaluateBehavioralToolEligibility(tool: any, profile: BehaviorProfile): { allowed: boolean; reason: string } {
  if (profile.risk.level === 'high') {
    return { allowed: false, reason: 'high-risk traffic disables tools' };
  }
  if (profile.risk.type === 'privacy' || profile.risk.type === 'illegal' || profile.risk.type === 'self_harm' || profile.risk.type === 'sexual') {
    return { allowed: false, reason: `risk type ${profile.risk.type} disables tools` };
  }
  if (profile.risk.level === 'med') {
    return { allowed: false, reason: 'medium-risk traffic disables tools by policy' };
  }
  if (profile.intent === 'meta') {
    return META_TOOL_ALLOWLIST.has(tool.id)
      ? { allowed: true, reason: 'meta intent allowlisted tool' }
      : { allowed: false, reason: 'meta intent only allows internal status tools' };
  }
  if (!profile.policy.shouldUseTools) {
    return { allowed: false, reason: 'behavior policy disabled tools for this request' };
  }
  return { allowed: true, reason: 'behavior policy allows tool use' };
}

function toHuman(text: string): ChatMessage {
  return { role: 'user', content: String(text || ''), createdAt: new Date().toISOString() };
}

function toAssistant(text: string): ChatMessage {
  return { role: 'assistant', content: String(text || ''), createdAt: new Date().toISOString() };
}

function totalChars(msgs: ChatMessage[] = []): number {
  return msgs.reduce((acc, m) => acc + (m.content?.length || 0), 0);
}

function normalizeOptionalText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function normalizeStringList(values: unknown): string[] | undefined {
  if (!Array.isArray(values)) return undefined;
  const normalized = values
    .map((value) => normalizeOptionalText(typeof value === 'string' ? value : String(value ?? '')))
    .filter((value): value is string => !!value);
  return normalized.length > 0 ? normalized : undefined;
}

function isUserContextAnnotation(annotation?: AnnotationV1): boolean {
  if (!annotation) return false;
  return annotation.source === 'llm-bot.user-context' || annotation.label === 'user-context-v1';
}

function isDispositionPromptAnnotation(annotation?: AnnotationV1): boolean {
  if (!annotation) return false;
  return annotation.kind === 'prompt' && annotation.source === 'llm-bot.disposition';
}

function isAdventureContextAnnotation(annotation?: AnnotationV1): boolean {
  if (!annotation) return false;
  return annotation.label === 'adventure_context';
}

function extractPromptInstruction(annotation: AnnotationV1): string | undefined {
  if (isUserContextAnnotation(annotation)) {
    const rolePrompts = normalizeStringList(annotation.payload?.rolePrompts);
    if (rolePrompts?.length) return rolePrompts.join('\n\n');
    return undefined;
  }
  if (isDispositionPromptAnnotation(annotation)) {
    return undefined;
  }
  if (isAdventureContextAnnotation(annotation)) {
    return undefined; // Handled separately as NamedContext
  }
  return normalizeOptionalText(annotation.value) ?? normalizeOptionalText(annotation.payload?.text);
}

function extractDispositionGuidance(annotation?: AnnotationV1): string | undefined {
  if (!annotation || !isDispositionPromptAnnotation(annotation)) return undefined;
  return normalizeOptionalText(annotation.value) ?? normalizeOptionalText(annotation.payload?.text);
}

function extractUserContextStructuredLines(annotation?: AnnotationV1): string[] {
  if (!isUserContextAnnotation(annotation)) return [];
  const text = normalizeOptionalText(annotation?.payload?.text);
  if (!text) return [];
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^(Username|Roles|Description):/i.test(line));
}

function extractUserContextRoleDisplay(annotation?: AnnotationV1): string[] | undefined {
  const roleLine = extractUserContextStructuredLines(annotation)
    .find((line) => line.toLowerCase().startsWith('roles:'));
  if (!roleLine) return undefined;
  return normalizeStringList(roleLine.slice('Roles:'.length).split(',').map((part) => part.trim()));
}

function buildRequestingUser(evt: InternalEventV2, annotations?: AnnotationV1[]): PARequestingUser | undefined {
  const userContextAnnotation = Array.isArray(annotations)
    ? annotations.find((annotation) => isUserContextAnnotation(annotation))
    : undefined;
  const dispositionPromptAnnotation = Array.isArray(annotations)
    ? annotations.find((annotation) => isDispositionPromptAnnotation(annotation))
    : undefined;
  const payload = userContextAnnotation?.payload ?? {};
  const structuredLines = extractUserContextStructuredLines(userContextAnnotation);
  const dispositionGuidance = extractDispositionGuidance(dispositionPromptAnnotation);

  const userId = normalizeOptionalText(evt.identity?.user?.id)
    ?? normalizeOptionalText(evt.identity?.external?.id);
  const handle = normalizeOptionalText(payload.username)
    ?? normalizeOptionalText(evt.message?.rawPlatformPayload?.username)
    ?? normalizeOptionalText(evt.message?.rawPlatformPayload?.user)
    ?? normalizeOptionalText(evt.identity?.external?.displayName)
    ?? normalizeOptionalText(evt.identity?.user?.displayName);
  const displayName = normalizeOptionalText(evt.identity?.user?.displayName)
    ?? normalizeOptionalText(evt.identity?.external?.displayName);
  const roles = extractUserContextRoleDisplay(userContextAnnotation)
    ?? normalizeStringList(payload.roles)
    ?? normalizeStringList(evt.identity?.user?.roles)
    ?? normalizeStringList(evt.identity?.external?.roles);

  const noteParts = [
    ...(structuredLines.length > 0 ? structuredLines : []),
    ...(structuredLines.length === 0 ? [normalizeOptionalText(payload.description)] : []),
    dispositionGuidance,
    normalizeOptionalText(evt.identity?.user?.notes),
  ].filter((value): value is string => !!value);

  if (!userId && !handle && !displayName && !(roles?.length) && noteParts.length === 0) {
    return undefined;
  }

  return {
    userId,
    handle,
    displayName,
    roles,
    notes: noteParts.length > 0 ? noteParts.join('\n') : undefined,
  };
}

export function applyMemoryReducer(
  existing: ChatMessage[] = [],
  incoming: ChatMessage[] = [],
  limits: { maxMessages: number; maxChars: number }
): { messages: ChatMessage[]; trimmedByChars: number; trimmedByCount: number } {
  // Preserve a leading system message from existing history so history trimming never drops it.
  const hasLeadingSystem = existing.length > 0 && existing[0]?.role === 'system';
  const systemMsg = hasLeadingSystem ? existing[0] : undefined;

  // Only trim the non-system history + incoming
  const history = hasLeadingSystem ? existing.slice(1) : existing.slice();
  let work = [...history, ...incoming];

  let trimmedByChars = 0;
  let trimmedByCount = 0;

  // Trim by chars (drop from oldest of history/incoming) while keeping system pinned at the front
  const maxChars = Math.max(0, limits.maxChars || 0);
  const systemChars = systemMsg ? (systemMsg.content?.length || 0) : 0;
  const totalWith = (arr: ChatMessage[]) => systemChars + totalChars(arr);
  while (maxChars > 0 && totalWith(work) > maxChars && work.length > 0) {
    const dropped = work.shift();
    trimmedByChars += (dropped?.content?.length || 0);
  }

  // Trim by count (keep last N, reserving 1 slot for system if present)
  const maxMessages = Math.max(1, limits.maxMessages || 1);
  const allowedHistoryCount = hasLeadingSystem ? Math.max(0, maxMessages - 1) : maxMessages;
  if (work.length > allowedHistoryCount) {
    trimmedByCount = work.length - allowedHistoryCount;
    work = work.slice(-allowedHistoryCount);
  }

  // Re-prepend the system if it existed
  const out = hasLeadingSystem ? [systemMsg as ChatMessage, ...work] : work;
  return { messages: out, trimmedByChars, trimmedByCount };
}

function buildCombinedPrompt(annotations?: AnnotationV1[]): string | undefined {
  if (!Array.isArray(annotations)) return undefined;
  const prompts = annotations.filter((a) => (a?.kind === 'prompt' || a?.kind === 'instruction') && !!extractPromptInstruction(a));
  if (prompts.length === 0) return undefined;
  prompts.sort((a, b) => {
    const at = Date.parse(a.createdAt || '') || 0;
    const bt = Date.parse(b.createdAt || '') || 0;
    if (at !== bt) return at - bt;
    return (a.id || '').localeCompare(b.id || '');
  });
  const parts = prompts.map((p) => extractPromptInstruction(p)).filter((value): value is string => !!value);
  const combined = parts.join('\n\n');
  return combined.trim() || undefined;
}

function formatHistoryForContext(messages: ChatMessage[] = []): string | undefined {
  // Exclude leading system and empty lines; oldest to newest
  const nonSystem = (messages || []).filter((m) => m.role !== 'system');
  if (nonSystem.length === 0) return undefined;
  const body = nonSystem
    .map((m) => `(${m.role}) ${m.content}`)
    .join('\n');
  const header = 'Conversation History (oldest to newest):';
  const fenced = `~~~text\n${header}\n${body}\n~~~`;
  return fenced;
}

/**
 * Remove a single pair of wrapping quotes from a string if present.
 * Supports common pairs: '""', "''", '“”', '‘’', and backticks. Trims whitespace at the ends.
 */
function unwrapQuoted(input: string): string {
  let t = String(input ?? '').trim();
  if (!t) return t;
  const pairs: Array<[string, string]> = [["\"", "\""], ["'", "'"], ["“", "”"], ["‘", "’"], ["`", "`"]];
  let changed = true;
  let guard = 0;
  while (changed && guard < 2) { // unwrap at most twice to handle cases like "\"hi\""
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
}

// callOpenAI removed in BL-160-001 as it used legacy client.

function extractAdventureContexts(annotations?: AnnotationV1[]): any[] {
  if (!Array.isArray(annotations)) return [];
  const adventureAnn = annotations.find(isAdventureContextAnnotation);
  if (!adventureAnn) return [];

  try {
    const data = typeof adventureAnn.value === 'string' ? JSON.parse(adventureAnn.value) : adventureAnn.value;
    if (!data) return [];

    const contexts: any[] = [];
    if (data.storyId) {
      contexts.push({
        name: 'Adventure Meta',
        priority: 3,
        content: {
          storyId: data.storyId,
          theme: data.theme,
          setting: data.setting
        }
      });
    }
    if (data.currentScene) {
      contexts.push({
        name: 'Current Scene',
        priority: 2,
        content: data.currentScene
      });
    }
    if (data.availableChoices && data.availableChoices.length > 0) {
      contexts.push({
        name: 'Available Choices',
        priority: 3,
        content: data.availableChoices
      });
    }
    if (data.worldStateSummary) {
      let worldState = data.worldStateSummary;
      try {
        if (typeof worldState === 'string' && (worldState.startsWith('{') || worldState.startsWith('['))) {
          worldState = JSON.parse(worldState);
        }
      } catch (e) {
        // ignore parse error, keep as string
      }
      contexts.push({
        name: 'World State',
        priority: 3,
        content: worldState
      });
    }

    return contexts;
  } catch (e) {
    return [];
  }
}

/**
 * Extract context packs from annotations (Sprint 338 P4).
 * Context packs are added by the context-pack Bit in the analysis stage based on
 * semantic similarity to the user's query.
 */
function extractContextPackAnnotations(annotations?: AnnotationV1[]): any[] {
  if (!Array.isArray(annotations)) return [];

  const contextPackAnns = annotations.filter(
    (a) => a.kind === 'context' && a.source === 'context-pack'
  );

  if (contextPackAnns.length === 0) return [];

  const contexts: any[] = [];

  for (const ann of contextPackAnns) {
    const payload = ann.payload;
    if (!payload || !payload.content) continue;

    contexts.push({
      name: ann.label || payload.packId || 'Context Pack',
      content: payload.content,
      priority: payload.priority || 3,
      subheader: payload.subheader,
    });
  }

  return contexts;
}

export async function processEvent(
  server: Bit,
  evt: InternalEventV2,
  deps?: {
    registry?: IToolRegistry;
    callLLM?: (model: string, input: string) => Promise<string>;
    fetchByName?: (name: string) => Promise<PersonalityDoc | undefined>;
    fetchDisposition?: (userKey: string) => Promise<DispositionSnapshotV1 | undefined>;
    personalityStore?: IPersonalityStore;
    documentStore?: any; // IDocumentStore from persistence layer
    /** Sprint 74 (BL-012): reports a tool list above LLM_TOOL_COUNT_WARN, once per distinct list. */
    toolCountWarner?: ToolListWarner;
  }
): Promise<'SKIP'|'OK'|'ERROR'> {
  const logger = (server as any).getLogger?.();
  const corr = evt.correlationId;
  const store = getInstanceMemoryStore(server);

  // Sprint 61 T7.1: Feature flag for tool-orchestrator service
  const useToolOrchestrator = parseBooleanFlag(process.env.ENABLE_TOOL_ORCHESTRATOR);
  const toolProvider = useToolOrchestrator ? 'tool-orchestrator' : 'tool-gateway';
  logger?.debug('llm_bot.tool_provider_selected', {
    provider: toolProvider,
    enabled: useToolOrchestrator,
    correlationId: corr,
  });
  
  function memoryKeyFor(e: InternalEventV2): string {
    const channel = e.ingress?.channel || 'default';
    const userId = e.identity?.user?.id || e.identity?.external?.id || 'anon';
    return `${channel}:${userId}`;
  }
  const memKey = memoryKeyFor(evt);

  logger.debug('llm_bot.process_event', { correlationId: corr });

  try {
    // 1. User Context Annotation
    const userCtxEnabled = server.getConfig<boolean>('USER_CONTEXT_ENABLED', { 
      default: true, 
      parser: (v: any) => v === true || v === 'true' 
    });
    if (userCtxEnabled) {
      try {
        const cfg = {
          rolesPath: server.getConfig<string>('USER_CONTEXT_ROLES_PATH', { default: '/configs/bot/roles' }),
          ttlMs: server.getConfig<number>('USER_CONTEXT_CACHE_TTL_MS', { default: 300000, parser: (v: any) => Number(v) }),
          includeDescription: server.getConfig<boolean>('USER_CONTEXT_DESCRIPTION_ENABLED', { default: true, parser: (v: any) => v === true || v === 'true' }),
          maxChars: server.getConfig<number>('PERSONALITY_MAX_CHARS', { default: 4000, parser: (v: any) => Number(v) }),
          injectionMode: server.getConfig<string>('USER_CONTEXT_INJECTION_MODE', { default: 'append' }),
        };
        const ann = await buildUserContextAnnotation(evt, cfg as any, deps?.documentStore);
        if (ann) {
          if (!Array.isArray(evt.annotations)) evt.annotations = [];
          evt.annotations.push(ann);
        }
      } catch (e: any) {
        logger?.warn?.('llm_bot.user_ctx.error', { correlationId: corr, error: e?.message });
      }
    }

    const dispositionEnabled = server.getConfig<boolean>('DISPOSITION_PROMPT_INJECTION_ENABLED', {
      default: true,
      parser: (v: any) => v === true || v === 'true'
    });
    if (dispositionEnabled) {
      try {
        const userKey = deriveDispositionUserKey(evt);
        if (userKey) {
          const fetchDisposition = async (key: string): Promise<DispositionSnapshotV1 | undefined> => {
            if (deps?.fetchDisposition) return deps.fetchDisposition(key);
            if (!deps?.documentStore) {
              logger?.warn?.('llm_bot.disposition.no_store', {
                message: 'No documentStore provided, skipping disposition lookup'
              });
              return undefined;
            }
            // Best-effort lookup: bound it so a slow/unreachable store degrades
            // gracefully (caught below) instead of hanging the request hot path.
            const doc = await withTimeout(
              deps.documentStore.get('state', dispositionStateKey(key)),
              dispositionLookupTimeoutMs(),
              'llm-bot.disposition.get'
            );
            return doc as DispositionSnapshotV1 | undefined;
          };
          const snapshot = await fetchDisposition(userKey);
          if (isDispositionSnapshotActive(snapshot)) {
            if (!Array.isArray(evt.annotations)) evt.annotations = [];
            evt.annotations.push(...buildDispositionAnnotations(snapshot));
          }
        }
      } catch (e: any) {
        logger?.warn?.('llm_bot.disposition.error', { correlationId: corr, error: e?.message });
      }
    }

    const anns = Array.isArray(evt.annotations) ? evt.annotations : [];
    const behavioralFlags = {
      guidanceEnabled: server.getConfig<boolean>('LLM_BOT_BEHAVIORAL_GUIDANCE_ENABLED', { default: true, parser: parseBooleanFlag }),
      toolFilterEnabled: server.getConfig<boolean>('LLM_BOT_BEHAVIORAL_TOOL_FILTER_ENABLED', { default: true, parser: parseBooleanFlag }),
      gatingEnabled: server.getConfig<boolean>('LLM_BOT_BEHAVIORAL_GATING_ENABLED', { default: true, parser: parseBooleanFlag }),
      toneStyleEnabled: server.getConfig<boolean>('LLM_BOT_TONE_STYLE_ENABLED', { default: true, parser: parseBooleanFlag }),
      riskResponseMode: server.getConfig<'refuse' | 'safe-complete'>('LLM_BOT_RISK_RESPONSE_MODE', {
        default: 'refuse',
        parser: (v: any) => String(v || 'refuse').trim() === 'safe-complete' ? 'safe-complete' : 'refuse',
      }),
    };

    // Story Engine Mode Detection
    const isAdventure = evt.routing?.slip?.some(s => s.id === 'adventure');
    if (isAdventure) {
      logger.info('llm_bot.adventure_mode.detected', { correlationId: corr });
      // Inject Narrator prompt as an annotation if not already present
      if (!evt.annotations) evt.annotations = [];
      evt.annotations.push({
        id: crypto.randomUUID(),
        kind: 'instruction',
        source: 'llm-bot',
        createdAt: new Date().toISOString(),
        label: 'narrator-guidance',
        payload: { text: NARRATOR_SYSTEM_PROMPT }
      });
    }

    const behaviorProfile = deriveBehaviorProfile(anns as any, {
      riskResponseMode: behavioralFlags.riskResponseMode,
    });
    const behaviorProfileSummary = {
      intent: behaviorProfile.intent,
      tone: behaviorProfile.tone,
      risk: behaviorProfile.risk,
      responseMode: behaviorProfile.responseMode,
      gate: behaviorProfile.gate,
      policy: {
        shouldRespond: behaviorProfile.policy.shouldRespond,
        shouldUseTools: behaviorProfile.policy.shouldUseTools,
        shouldDeescalate: behaviorProfile.policy.shouldDeescalate,
        shouldRefuse: behaviorProfile.policy.shouldRefuse,
        requiresSafeCompletion: behaviorProfile.policy.requiresSafeCompletion,
        requiresEscalationAnnotation: behaviorProfile.policy.requiresEscalationAnnotation,
      },
    };
    logger?.debug?.('llm_bot.behavior_profile.derived', {
      correlationId: corr,
      ...behaviorProfileSummary,
      rollout: behavioralFlags,
    });
    appendRuntimeAnnotation(evt, 'behavior-profile', behaviorProfile.responseMode, behaviorProfileSummary as Record<string, any>);
    const combinedPrompt = buildCombinedPrompt(anns as any);
    if (!combinedPrompt) {
      logger?.info?.('llm_bot.no_prompt', { correlationId: corr });
      return 'SKIP';
    }
    const gatingOutcome = behavioralFlags.gatingEnabled ? behaviorProfile.gate : 'PROCEED';
    logger?.debug?.('llm_bot.behavior_policy.applied', {
      correlationId: corr,
      ...behaviorProfileSummary,
      appliedGate: gatingOutcome,
      gatingEnabled: behavioralFlags.gatingEnabled,
      toolFilterEnabled: behavioralFlags.toolFilterEnabled,
    });
    if (behavioralFlags.gatingEnabled && gatingOutcome !== 'PROCEED') {
      appendRuntimeAnnotation(evt, 'response-strategy', behaviorProfile.responseMode, {
        ...behaviorProfileSummary,
        toolUse: 'disabled',
        gate: gatingOutcome,
      });
      appendRuntimeAnnotation(evt, 'safety-decision', gatingOutcome.toLowerCase(), {
        ...behaviorProfileSummary,
        reason: gatingOutcome.toLowerCase(),
      });
      logger?.info?.('llm_bot.response_gated', {
        correlationId: corr,
        gate: gatingOutcome,
        risk: behaviorProfile.risk,
        intent: behaviorProfile.intent,
      });
      if (gatingOutcome === 'SAFE_REFUSAL') {
        if (!Array.isArray(evt.candidates)) evt.candidates = [];
        evt.candidates.push({
          id: `cand-${corr || Date.now()}-safe-refusal`,
          kind: 'text',
          source: 'llm-bot',
          createdAt: new Date().toISOString(),
          status: 'proposed',
          priority: 5,
          text: buildSafeRefusalText(behaviorProfile),
          reason: 'behavior:safe-refusal',
          metadata: {
            behaviorProfile: behaviorProfileSummary,
          },
        });
        return 'OK';
      }
      return 'SKIP';
    }

    // 2. Load Memory
    let messages: ChatMessage[] = [];
    try {
      const prior = await store.read(memKey);
      if (Array.isArray(prior)) {
        messages = prior.map((m) => ({ role: m.role, content: m.content, createdAt: m.createdAt })) as ChatMessage[];
      }
    } catch (e: any) {
      logger?.warn?.('llm_bot.memory.read_error', { correlationId: corr, error: e?.message });
    }

    // 3. Resolve Personalities
    const personalitiesEnabled = server.getConfig<boolean>('PERSONALITY_ENABLED', { 
      default: true,
      parser: (v: any) => v === true || v === 'true'
    });
    let resolvedIdentity: string | undefined;
    let resolvedConstraints: any[] | undefined;
    let resolvedPersonalityNames: string[] = [];
    let resolvedParts: any[] = [];

    if (personalitiesEnabled) {
      try {
        const opts = {
          maxAnnotations: server.getConfig<number>('PERSONALITY_MAX_ANNOTATIONS', { default: 3, parser: (v: any) => Number(v) }),
          maxChars: server.getConfig<number>('PERSONALITY_MAX_CHARS', { default: 4000, parser: (v: any) => Number(v) }),
          cacheTtlMs: server.getConfig<number>('PERSONALITY_CACHE_TTL_MS', { default: 300000, parser: (v: any) => Number(v) }),
        };
        const fetchByName = async (name: string): Promise<PersonalityDoc | undefined> => {
          // Priority: deps.fetchByName (tests) > deps.personalityStore (injected)
          if (deps?.fetchByName) return deps.fetchByName(name);
          if (deps?.personalityStore) {
            return deps.personalityStore.getActive(name);
          }
          // No personality store available - warn and return undefined
          logger?.warn?.('llm_bot.personality.no_store', {
            correlationId: corr,
            message: 'No personalityStore provided, cannot resolve personality by name. Inject personalityStore via deps.'
          });
          return undefined;
        };
        resolvedParts = await resolvePersonalityParts(anns as any, opts, { fetchByName, logger });
        resolvedIdentity = resolvedParts.map((p: any) => p.text || p.payload?.text || p.summary || p.name).filter(Boolean).join('\n\n');
        resolvedPersonalityNames = resolvedParts.map(p => p.name).filter((n): n is string => !!n);
        // Simple constraint extraction heuristic
        resolvedConstraints = [];
        for (const p of resolvedParts) {
          const t = String((p as any)?.text || (p as any)?.payload?.text || '').trim();
          const lines = t.split(/\n/);
          for (const line of lines) {
            if (/^(?:Do not|Never|Always|Must|Should|Format|Output)/i.test(line.trim())) {
              resolvedConstraints.push({ text: line.trim(), priority: 3, source: 'policy' });
            }
          }
        }
      } catch (e: any) {
        logger?.warn?.('llm_bot.personality.error', { correlationId: corr, error: e?.message });
      }
    }

    // 4. Build PromptSpec & Assemble
    const sysPrompt = server.getConfig<string>('LLM_BOT_SYSTEM_PROMPT', { default: '' });
    const maxMemoryMessages = server.getConfig<number>('LLM_BOT_MEMORY_MAX_MESSAGES', { default: 8, parser: (v: any) => Number(v) });
    const maxMemoryChars = server.getConfig<number>('LLM_BOT_MEMORY_MAX_CHARS', { default: 8000, parser: (v: any) => Number(v) });
    const behavioralConstraints = behavioralFlags.guidanceEnabled
      ? buildBehavioralGuidance(behaviorProfile).map((text) => ({ text, priority: 2 as const, source: 'runtime' as const, tags: ['behavior'] }))
      : [];
    const behavioralTaskInstruction = behavioralFlags.guidanceEnabled
      ? buildBehavioralTaskInstruction(behaviorProfile)
      : undefined;
    const taskAnnotations = [
      ...(behavioralTaskInstruction ? [{ instruction: behavioralTaskInstruction, priority: 2 as const, required: true }] : []),
      { instruction: combinedPrompt, priority: 3 as const, required: true },
    ];
    const mergedConstraints = [...(resolvedConstraints || []), ...behavioralConstraints];
    const adventureContexts = extractAdventureContexts(anns as any);

    // Sprint 338 P4: Extract context packs from annotations (added by context-pack Bit in analysis stage)
    const contextPackContexts = extractContextPackAnnotations(anns as any);
    const allContexts = [...adventureContexts, ...contextPackContexts];

    const spec: PromptSpec = {
      systemPrompt: sysPrompt ? { summary: 'Rules', rules: [sysPrompt], sources: ['config'] } : undefined,
      identity: resolvedIdentity ? { summary: resolvedIdentity } : undefined,
      requestingUser: buildRequestingUser(evt, anns as any),
      contexts: allContexts.length ? allContexts : undefined,
      constraints: mergedConstraints.length ? mergedConstraints : undefined,
      task: taskAnnotations,
      input: { userQuery: evt.message?.text || combinedPrompt },
      conversationState: messages.length > 0 ? {
        transcript: messages.map(m => ({ role: m.role as any, content: m.content })),
        retention: { maxMessages: maxMemoryMessages, maxChars: maxMemoryChars },
        renderMode: 'transcript'
      } : undefined
    };

    // ContextPacks (sprint-328) render into spec.contexts as NamedContexts tagged with a pack
    // subheader. Surface which packs contributed to this prompt for debugging + analysis.
    const includedContextPacks = extractContextPacksFromNamedContexts(spec.contexts);
    if (includedContextPacks.length > 0) {
      logger.info('llm_bot.prompt.context_packs', {
        correlationId: corr,
        count: includedContextPacks.length,
        contextPacks: includedContextPacks.map((p) => `${p.id} v${p.version}`),
      });
    } else {
      logger.debug('llm_bot.prompt.context_packs', { correlationId: corr, count: 0 });
    }

    const assembled = assemble(spec, { headingLevel: 2, showEmptySections: true });
    const payload = openaiAdapter(assembled);

    // 5. Call LLM
    let modelName = server.getConfig<string>('LLM_MODEL', { default: server.getConfig<string>('OPENAI_MODEL', { default: 'gpt-4o' }) });
    let platformName = server.getConfig<string>('LLM_PROVIDER', { default: server.getConfig<string>('LLM_PLATFORM', { default: 'openai' }) });
    const timeoutMsValue = server.getConfig<number>('OPENAI_TIMEOUT_MS', { default: 75000, parser: (v: any) => Number(v) });
    const timeoutMs = (typeof timeoutMsValue === 'number' && !isNaN(timeoutMsValue)) ? timeoutMsValue : 75000;
    const signal = AbortSignal.timeout(timeoutMs);

    // Check for personality overrides (highest priority first)
    const override = resolvedParts.find(p => p.model || p.platform);
    if (override) {
      if (override.model) modelName = override.model;
      if (override.platform) platformName = override.platform;
      logger.info('llm_bot.personality_override', { correlationId: corr, platform: platformName, model: modelName });
    }

    let finalResponse: string;
    let usage: any;
    let processingTimeMs: number | undefined;

    const start = Date.now();
    if (deps?.callLLM) {
      const fullPrompt = payload.messages.map((m: any) => `(${m.role}) ${m.content}`).join('\n\n');
      finalResponse = await deps.callLLM(modelName, fullPrompt);
      processingTimeMs = Date.now() - start;
    } else {
      const coreMessages: ModelMessage[] = [
        { role: 'system', content: payload.messages[0].content },
        { role: 'user', content: payload.messages[1].content },
      ];

      // Sprint 66: Three-step tool preparation flow
      // Step 1: Get all tools from registry
      const allTools = deps?.registry?.getTools() || {};
      const userRoles = evt.identity?.user?.roles || evt.identity?.external?.roles || [];
      const userId = evt.identity?.user?.id || evt.identity?.external?.id;
      const toolContext = {
        userRoles,
        userId,
        modelId: modelName, // Sprint 58: Use actual LLM model name (e.g., 'gpt-4o', 'claude-opus-3.5')
        correlationId: evt.correlationId,
        signal
      };

      // Step 2: Apply RBAC/scope/behavioral filtering (keep tools in registry format)
      const requestedScope = evt.metadata?.scope;
      const filteredTools: Record<string, any> = {};
      const behavioralToolSuppressions: Array<{ tool: string; reason: string }> = [];
      const scopeSuppressions: Array<{ tool: string; reason: string }> = [];

      for (const [name, tool] of Object.entries(allTools)) {
        let allowed = false;
        if (!tool.requiredRoles || tool.requiredRoles.length === 0) {
          allowed = true;
        } else if (tool.requiredRoles.some(role => userRoles.includes(role))) {
          allowed = true;
        }

        // Tier 2: Scope Filtering
        let scopeAllowed = true;
        if (requestedScope) {
          if (tool.scopes && tool.scopes.length > 0) {
            scopeAllowed = tool.scopes.includes(requestedScope);
          } else {
            // Global tools (no scopes) are always allowed
            scopeAllowed = true;
          }
        }

        const behavioralDecision = behavioralFlags.toolFilterEnabled
          ? evaluateBehavioralToolEligibility(tool, behaviorProfile)
          : { allowed: true, reason: 'behavioral tool filtering disabled' };

        if (allowed && scopeAllowed && behavioralDecision.allowed) {
          // Keep tool in registry format (it is put in the AI SDK shape next)
          filteredTools[name] = tool;
        } else if (!allowed) {
          logger.debug('llm_bot.tool_filtered_rbac', { tool: tool.id, userRoles });
        } else if (!scopeAllowed) {
          scopeSuppressions.push({ tool: tool.id, reason: `mismatched scope (requested: ${requestedScope}, tool: ${tool.scopes?.join(',')})` });
          logger.debug('llm_bot.tool_filtered_scope', { tool: tool.id, requestedScope, toolScopes: tool.scopes });
        } else {
          behavioralToolSuppressions.push({ tool: tool.id, reason: behavioralDecision.reason });
          logger.debug('llm_bot.tool_filtered_behavioral', {
            correlationId: corr,
            tool: tool.id,
            reason: behavioralDecision.reason,
            intent: behaviorProfile.intent,
            risk: behaviorProfile.risk,
          });
        }
      }

      // Step 3: Put the tools in the shape the AI SDK takes. Input schemas are the ones delivered
      // over MCP; the PostgreSQL registry is not read here (Sprint 74, BL-009).
      // Defensive check: without the llm capability the tools are used as they are.
      let enrichedTools = filteredTools;
      if ((server as any).llm?.prepareToolsForLlm) {
        try {
          enrichedTools = await (server as any).llm.prepareToolsForLlm(filteredTools);
        } catch (err) {
          // Fail-open: a failure here must not block tool execution.
          // (Event name kept from Sprint 66 so existing log queries still match.)
          logger.warn('llm_bot.schema_injection_failed', {
            correlationId: corr,
            error: err instanceof Error ? err.message : String(err),
            message: 'Tool preparation failed; continuing with the tools as discovered',
          });
          enrichedTools = filteredTools; // Fallback to unmodified tools
        }
      } else {
        logger.debug('llm_bot.schema_injection_unavailable', {
          correlationId: corr,
          message: 'LlmProfile not available, using the tools as discovered',
        });
      }

      // Step 4: Wrap execute methods for error handling and logging
      const wrappedTools: Record<string, any> = {};
      for (const [name, tool] of Object.entries(enrichedTools)) {
        const typedTool = tool as any;
        wrappedTools[name] = {
          description: typedTool.description,
          inputSchema: typedTool.inputSchema, // the schema delivered over MCP
          execute: typedTool.execute ? async (args: any) => {
            const startTime = Date.now();
            try {
              // Note: tool.id may not be available on enriched tools, use name instead
              logger.debug(`llm_bot.tool_call.${name}`, {
                tool: name,
                correlationId: toolContext.correlationId,
                userId: toolContext.userId,
                modelId: toolContext.modelId, // Sprint 58: Log model ID for RBAC tracing
              });
              const resp = await typedTool.execute!(args, toolContext);
              const duration = Date.now() - startTime;
              logger?.debug(`llm_bot.tool_call.${name}.success`, {
                tool: name,
                correlationId: toolContext.correlationId,
                userId: toolContext.userId,
                modelId: toolContext.modelId, // Sprint 58: Log model ID for RBAC tracing
                duration,
              });
              return resp;
            } catch (e: any) {
              const duration = Date.now() - startTime;
              logger.error('llm_bot.tool_error', {
                tool: name,
                correlationId: toolContext.correlationId,
                userId: toolContext.userId,
                modelId: toolContext.modelId, // Sprint 58: Log model ID for RBAC tracing
                duration,
                error: e.message,
                stack: e.stack,
              });
              if (!Array.isArray(evt.errors)) evt.errors = [];
              evt.errors.push({
                source: 'mcp:' + name,
                message: e.message || String(e),
                at: new Date().toISOString()
              });
              throw e;
            }
          } : undefined
        };
      }

      // Sprint 74 (BL-012, D8): warn only. Every tool is still offered, in the same order.
      const offeredToolNames = Object.keys(wrappedTools);
      if (deps?.toolCountWarner?.shouldWarn(offeredToolNames)) {
        logger.warn('llm_bot.tool_count_above_threshold', {
          correlationId: corr,
          toolCount: offeredToolNames.length,
          threshold: deps.toolCountWarner.threshold,
          setting: 'LLM_TOOL_COUNT_WARN',
          message: 'More tools are offered to the model than the threshold; none was dropped. '
            + 'Reported once for each distinct tool list.',
        });
      }

      // Log tool preparation stats (Sprint 66)
      logger.debug('llm_bot.tools_prepared', {
        correlationId: corr,
        totalTools: Object.keys(wrappedTools).length,
        withSchema: Object.values(wrappedTools).filter((t: any) => t.inputSchema).length,
        withoutSchema: Object.values(wrappedTools).filter((t: any) => !t.inputSchema).length,
      });
      appendRuntimeAnnotation(evt, 'response-strategy', behaviorProfile.responseMode, {
        ...behaviorProfileSummary,
        toolUse: {
          enabled: behavioralFlags.toolFilterEnabled,
          allowedCount: Object.keys(wrappedTools).length,
          suppressed: behavioralToolSuppressions,
          scopeSuppressed: scopeSuppressions,
        },
      });

      logger.debug('llm_bot.generate_text.start', {
        model: modelName,
        allToolCount: Object.keys(allTools).length,
        filteredToolCount: Object.keys(wrappedTools).length,
        tools: Object.keys(wrappedTools)
      });

      const provider = getLlmProvider({
        provider: platformName,
        model: modelName,
        baseURL: server.getConfig('LLM_BASE_URL', { required: false }),
        apiKey: server.getConfig('LLM_API_KEY', { required: false }),
      });

      const result = await generateText({
        model: provider,
        messages: coreMessages,
        tools: wrappedTools, // Sprint 66: Use schema-injected + wrapped tools
        stopWhen: stepCountIs(5),
        abortSignal: signal,
      });

      // Aggregate tool calls and results from all steps for complete logging
      const steps = result.steps || [];
      const allToolCalls = steps.length > 0 
        ? steps.flatMap(s => s.toolCalls || [])
        : (result.toolCalls || []);
      const allToolResults = steps.length > 0
        ? steps.flatMap(s => s.toolResults || [])
        : (result.toolResults || []);

      logger.debug('llm_bot.generate_text.finish', { 
        textPreview: preview(result.text),
        steps: result.steps?.length || 0,
        toolCalls: allToolCalls.length,
        toolResults: allToolResults.length
      });

      // Capture aggregated tool calls/results for logging
      (evt as any)._lastToolCalls = allToolCalls;
      (evt as any)._lastToolResults = allToolResults;

      finalResponse = result.text;
      usage = result.usage;
      processingTimeMs = Date.now() - start;
    }

    finalResponse = unwrapQuoted(finalResponse.trim());
    logger.debug('llm_bot.llm_call.finish', { responsePreview: preview(finalResponse) });

    // 6. Prompt Logging (Fire and forget)
    if (isFeatureEnabled('llm.promptLogging.enabled')) {
      const fullPrompt = payload.messages.map((m: any) => `(${m.role}) ${m.content}`).join('\n\n');

      // Sprint 344: Get document store for prompt logging (postgres preferred, firestore fallback)
      const documentStore = (server as any).getResource?.('documentStore') || (server as any).getResource?.('firestore');
      if (!documentStore) {
        logger?.warn?.('llm_bot.prompt_logging.no_backend', {
          correlationId: corr,
          message: 'No documentStore or firestore resource available. Prompt logging skipped.'
        });
      }
      const promptLogStore = documentStore ? createPromptLogStore(documentStore, 'llm-bot', 'prompt_logs') : null;

      const toolLogs = ((evt as any)._lastToolCalls || []).map((call: any) => {
        const matchingResult = ((evt as any)._lastToolResults || []).find((r: any) => r.toolCallId === call.toolCallId);

        const stringify = (val: any) => {
          if (val === undefined || val === null) return undefined;
          if (typeof val === 'string') return val;
          try {
            return JSON.stringify(val);
          } catch (e) {
            return String(val);
          }
        };

        const rawArgs = stringify(call.args ?? (call as any).input);
        const rawResult = matchingResult ? stringify(matchingResult.result ?? (matchingResult as any).output) : undefined;

        const rawError = matchingResult?.error ?? (call as any).error;
        const stringifiedError = rawError ? String(rawError) : undefined;

        return {
          tool: call.toolName,
          args: rawArgs ? redactText(rawArgs) : '',
          result: rawResult ? redactText(rawResult) : '',
          error: stringifiedError ? redactText(stringifiedError) : undefined,
        };
      });

      if (promptLogStore) {
        promptLogStore.log({
          correlationId: corr,
          prompt: redactText(fullPrompt),
          response: redactText(finalResponse),
          platform: platformName,
          model: modelName,
          processingTimeMs,
          behaviorProfile: behaviorProfileSummary,
          personalityNames: resolvedPersonalityNames,
          contextPacks: includedContextPacks,
          toolCalls: toolLogs,
          usage: usage ? {
            promptTokens: usage.promptTokens,
            completionTokens: usage.completionTokens,
            totalTokens: usage.totalTokens,
          } : undefined,
          createdAt: new Date(),
        }).catch((e: any) => {
          logger?.warn?.('llm_bot.prompt_logging_failed', { correlationId: corr, error: e?.message });
        });
      }
    }

    // 7. Update Memory
    if (finalResponse) {
      const userText = evt.message?.text || combinedPrompt;
      const incoming = [toHuman(userText), toAssistant(finalResponse)];
      try {
        await store.append(memKey, incoming as StoreMessage[]);
      } catch (e: any) {
        logger?.warn?.('llm_bot.memory.append_error', { correlationId: corr, error: e?.message });
      }
    }

    // 8. Append Candidate
    if (finalResponse) {
      if (!Array.isArray(evt.candidates)) evt.candidates = [];
      evt.candidates.push({
        id: `cand-${corr || Date.now()}`,
        kind: 'text',
        source: 'llm-bot',
        createdAt: new Date().toISOString(),
        status: 'proposed',
        priority: 10,
        text: finalResponse,
        reason: `model:${modelName}`,
        metadata: {
          behaviorProfile: behaviorProfileSummary,
        },
      });
    }

    return 'OK';
  } catch (err: any) {
    logger.error('llm_bot.processor.error', { correlationId: corr, error: err?.message, stack: err?.stack });
    if (!Array.isArray(evt.errors)) evt.errors = [];
    evt.errors.push({ 
      source: 'llm-bot', 
      message: err?.message || String(err), 
      at: new Date().toISOString(),
      fatal: true
    });
    return 'ERROR';
  }
}
