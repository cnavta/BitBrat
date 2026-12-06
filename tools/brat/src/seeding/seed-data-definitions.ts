/**
 * Sprint 352: Persistence-Agnostic Seed Data Definitions
 *
 * Story S6.1: Define canonical seed data based on initial-seed-data-spec.md.
 * This is the single source of truth for seed data, used by both PostgreSQL
 * and Firestore seed writers.
 */

import * as crypto from 'crypto';
import { SeedDataSet, SeedingOptions } from './seed-data-types';

/**
 * Generate complete seed data set
 *
 * @param options - Seeding options
 * @returns Complete seed data set
 */
export function generateSeedData(options: SeedingOptions = {}): SeedDataSet {
  const botName = options.botName || 'BitBrat';

  return {
    routingRules: getInitialRoutingRules(botName),
    reflexes: getInitialReflexes(),
    personalities: getInitialPersonalities(botName),
    contextPacks: getInitialContextPacks(),
    apiTokens: getInitialApiTokens(options.apiToken),
  };
}

/** Sprint 72 (D19): id of the routing rule that sends import requests to tool-orchestrator. */
export const MCP_IMPORT_REQUEST_RULE_ID = 'mcp-import-request';

/**
 * Sprint 72 (D19): route `mcp.import.requested.v1` (a plain api-gateway frame, stage 'initial') straight
 * to tool-orchestrator's import handler on the step topic internal.mcp.import.requested.v1.
 * - priority 5: lower than every other rule (lowest in use on staging is 10, BL-001), so it wins
 *   over initial-contextualization (100), which matches every initial event;
 * - skips auth, reflex and query-analysis: no LLM call, no user record; authorization is
 *   tool-orchestrator's (ingress.principal + mcp:import, D16);
 * - maxAttempts 1: an import is not retried by the router; the client re-sends with a new correlationId.
 * Existing environments get this rule as a single-row upsert (mcpImportRuleUpsertSql), never a full
 * `brat seed`, which would overwrite every seeded rule.
 */
export function getMcpImportRequestRule() {
  return {
    id: MCP_IMPORT_REQUEST_RULE_ID,
    enabled: true,
    priority: 5,
    description: 'Route external MCP import requests (mcp.import.requested.v1) to tool-orchestrator (Sprint 72)',
    logic: JSON.stringify({
      and: [
        { '==': [{ var: 'type' }, 'mcp.import.requested.v1'] },
        { '==': [{ var: 'routing.stage' }, 'initial'] },
      ],
    }),
    routing: {
      slip: [
        {
          v: '1',
          id: 'tool-orchestrator',
          nextTopic: 'internal.mcp.import.requested.v1',
          attributes: { origin: 'event-router' },
          maxAttempts: 1,
        },
      ],
      stage: 'reaction',
    },
    enrichments: {
      annotations: [],
    },
  };
}

/** The routing_rules.data JSON the seed writer stores for a rule (same shape as seedRoutingRules). */
export function routingRuleRowData(rule: ReturnType<typeof getMcpImportRequestRule>) {
  return {
    enabled: rule.enabled,
    priority: rule.priority,
    description: rule.description,
    logic: rule.logic,
    routing: rule.routing,
    enrichments: rule.enrichments || null,
  };
}

/**
 * SQL for an EXISTING environment (Sprint 72, D19): upsert only the import rule, or remove it. Never run
 * a full `brat seed` there (it overwrites every seeded rule). Single quotes in the JSON are escaped.
 */
export function mcpImportRuleUpsertSql(): { upsert: string; remove: string } {
  const json = JSON.stringify(routingRuleRowData(getMcpImportRequestRule())).replace(/'/g, "''");
  return {
    upsert:
      `INSERT INTO routing_rules (id, data, created_at, updated_at) VALUES ('${MCP_IMPORT_REQUEST_RULE_ID}', '${json}'::jsonb, NOW(), NOW()) ` +
      `ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW();`,
    remove: `DELETE FROM routing_rules WHERE id = '${MCP_IMPORT_REQUEST_RULE_ID}';`,
  };
}

/**
 * Get initial routing rules (4 rules from spec, plus the Sprint 72 import rule)
 */
function getInitialRoutingRules(botName: string) {
  return [
    // 0. External MCP import requests (Sprint 72, D19)
    getMcpImportRequestRule(),

    // 1. Initial Contextualization
    {
      id: 'initial-contextualization',
      enabled: true,
      priority: 100,
      description: 'Route initial events to auth, reflex, query-analysis, and event-router for contextualization stage',
      logic: JSON.stringify({ '==': [{ var: 'routing.stage' }, 'initial'] }),
      routing: {
        slip: [
          {
            v: '1',
            id: 'auth',
            nextTopic: 'internal.auth.v1',
            attributes: { origin: 'event-router' },
            maxAttempts: 3,
          },
          {
            v: '1',
            id: 'reflex',
            nextTopic: 'internal.reflex.v1',
            attributes: { origin: 'event-router' },
            maxAttempts: 3,
          },
          {
            v: '1',
            id: 'query-analysis',
            nextTopic: 'internal.query.analysis.v1',
            attributes: { origin: 'event-router' },
            maxAttempts: 3,
          },
          {
            v: '1',
            id: 'event-router',
            nextTopic: 'internal.enriched.v1',
            attributes: { origin: 'event-router' },
            maxAttempts: 3,
          },
        ],
        stage: 'contextualization',
      },
    },

    // 2. Bot Mention Reaction
    {
      id: 'contextualization-reaction-bot',
      enabled: true,
      priority: 10,
      description: `${botName} Bot mention`,
      logic: JSON.stringify({
        text_contains: [{ var: 'message.text' }, `@${botName}`, true],
      }),
      routing: {
        slip: [
          {
            v: '1',
            id: 'llm-bot',
            nextTopic: 'internal.llmbot.v1',
            attributes: { origin: 'event-router' },
            maxAttempts: 3,
          },
        ],
        stage: 'initial',
      },
      enrichments: {
        annotations: [
          {
            id: 'a1',
            kind: 'personality',
            value: botName,
          },
          {
            id: 'a2',
            kind: 'prompt',
            value: "Create an appropriate answer to user {{username}}'s latest message.",
          },
        ],
      },
    },

    // 3. Adventure Command
    {
      id: 'contextualization-reaction-adventure',
      enabled: true,
      priority: 40,
      description: 'Route !adventure commands to story engine and LLM bot',
      logic: JSON.stringify({
        and: [
          { '==': [{ var: 'routing.stage' }, 'contextualization'] },
          { re_test: [{ var: 'message.text' }, '^!adventure', 'i'] },
        ],
      }),
      routing: {
        slip: [
          {
            v: '1',
            id: 'story-engine',
            nextTopic: 'internal.story.enrich.v1',
            attributes: { origin: 'event-router' },
            maxAttempts: 3,
          },
          {
            v: '1',
            id: 'llm-bot',
            nextTopic: 'internal.llmbot.v1',
            attributes: { origin: 'event-router' },
            maxAttempts: 3,
          },
        ],
        stage: 'reaction',
      },
      enrichments: {
        annotations: [
          {
            id: 'a1',
            kind: 'personality',
            value: botName,
          },
          {
            id: 'a2',
            kind: 'prompt',
            value: 'The user is in adventure mode, please react accordingly',
          },
        ],
      },
    },

    // 4. Chuck Norris Joke
    {
      id: 'contextualization-reaction-cnj',
      enabled: true,
      priority: 100,
      description: 'Create a Chuck Norris Joke for the user',
      logic: JSON.stringify({
        and: [
          { '==': [{ var: 'routing.stage' }, 'contextualization'] },
          { re_test: [{ var: 'message.text' }, '^cnj', 'i'] },
        ],
      }),
      routing: {
        slip: [
          {
            v: '1',
            id: 'llm-bot',
            nextTopic: 'internal.llmbot.v1',
            attributes: { origin: 'event-router' },
            maxAttempts: 3,
          },
        ],
        stage: 'reaction',
      },
      enrichments: {
        annotations: [
          {
            id: 'a1',
            kind: 'prompt',
            value: 'Generate one original Chuck Norris joke. Do not reuse classic structures like roundhouse kicks, counting to infinity, or glaring-atoms tropes. Avoid tech-centric humor unless it\'s genuinely unexpected. Explore any domain—nature, mythology, sports, cooking, art, everyday life, or the absurd. Use a fresh comedic structure and keep it under 20 words with a surprising punchline.',
          },
        ],
      },
    },

    // 5. Progress Message Generation (Sprint 377)
    {
      id: 'progress-to-llm-bot',
      enabled: true,
      priority: 95,
      description: 'Route progress events to llm-bot for contextual message generation (Sprint 377)',
      logic: JSON.stringify({
        and: [
          { '==': [{ var: 'type' }, 'chat.progress.v1'] },
        ],
      }),
      routing: {
        slip: [
          {
            v: '1',
            id: 'llm-bot-progress',
            nextTopic: 'internal.llmbot.v1',
            attributes: {
              origin: 'event-router',
              progressMessage: true,
            },
            maxAttempts: 2,
          },
        ],
        stage: 'initial',
      },
      enrichments: {
        annotations: [],
      },
    },
  ];
}

/**
 * Get initial reflexes (1 reflex: !ping from spec)
 */
function getInitialReflexes() {
  return [
    {
      id: 'ping-reflex',
      name: 'Chat !ping responder',
      tags: ['chat-command', 'ping', 'twitch'],
      match: {
        type: 'exact' as const,
        field: 'message.text',
        pattern: '!ping',
        caseSensitive: false,
      },
      active: true,
      priority: 50,
      conditions: {
        eventTypes: ['chat.message.v1'],
        minAuthLevel: 0,
      },
      description: "Responds with 'Pong!' when a Twitch chat message is exactly '!ping'.",
      candidateTemplate: 'Pong!',
    },
  ];
}

/**
 * Get initial personalities (1 personality: default bot from spec)
 */
function getInitialPersonalities(botName: string) {
  return [
    {
      id: botName.toLowerCase(),
      name: botName,
      text: `You are ${botName}, a helpful AI assistant.`,
      status: 'active' as const,
      version: 1,
      tags: ['default', 'assistant'],
    },
  ];
}

/**
 * Get initial context packs (3 packs from spec)
 *
 * Note: Content is auto-generated from buildInternalEventSchemaPack(),
 * buildRouterJsonLogicPack(), etc. For seeding purposes, we provide
 * placeholder content that will be replaced by actual generators.
 */
function getInitialContextPacks() {
  return [
    {
      id: 'schema.internal-event-v2',
      version: 1,
      title: 'Internal Event V2 Schema',
      priority: 1,
      format: 'markdown' as const,
      source: 'platform-core',
      content: '# Internal Event V2 Schema\n\nAuto-generated schema documentation.',
    },
    {
      id: 'router.jsonlogic-guide',
      version: 1,
      title: 'Event Router JsonLogic Guide',
      priority: 1,
      format: 'markdown' as const,
      source: 'platform-core',
      content: '# Event Router JsonLogic Guide\n\nAuto-generated JsonLogic documentation.',
    },
    {
      id: 'scheduler.guide',
      version: 1,
      title: 'Scheduler Usage Guide',
      priority: 2,
      format: 'markdown' as const,
      source: 'platform-core',
      content: '# Scheduler Usage Guide\n\nCron syntax and event definition guide.',
    },
  ];
}

/**
 * Get initial API tokens (1 token: admin from spec)
 */
function getInitialApiTokens(providedToken?: string) {
  // Generate or use provided token
  const token = providedToken || crypto.randomUUID();

  // Generate SHA-256 hash
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

  return [
    {
      userId: 'brat-admin',
      description: 'Initial admin token for BitBrat CLI',
      token,
      tokenHash,
    },
  ];
}
