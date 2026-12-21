/**
 * Tool workbench contracts (Sprint 75, technical-architecture.md section 4).
 *
 * One definition shared by the admin-ui Bit, the bitbrat-dev MCP tools and the web application
 * (which imports this file through a Vite alias). It must stay free of Node-only imports: the only
 * allowed import is `zod` (a test enforces this).
 */
import { z } from 'zod';

// ---------------------------------------------------------------------------------------------
// Primitive vocabulary
// ---------------------------------------------------------------------------------------------

/** A valid namespace path. Same rule as `NAMESPACE_PATTERN` in src/common/mcp/namespace-endpoints.ts (a test keeps them equal). */
export const NAMESPACE_PATH_PATTERN = /^[a-z0-9-]+(\/[a-z0-9-]+)*$/;

/**
 * How an advertised name was derived (sprint 381, planning/sprint-381-td8yje/technical-architecture.md §5.1).
 * `qualified`: `bit.*` as `<service>.bit.*`; `override`: the registry `advertisedName` (external `as:`);
 * `canonical`: the canonical name; `truncated`: cut to the 128-character limit; `bare`: an own tool without a row rule.
 */
export const DERIVATIONS = ['qualified', 'override', 'canonical', 'truncated', 'bare'] as const;
export const derivationSchema = z.enum(DERIVATIONS);
export type Derivation = z.infer<typeof derivationSchema>;

export const REGISTRY_SOURCES = ['internal', 'mcp', 'composition'] as const;
export const registrySourceSchema = z.enum(REGISTRY_SOURCES);

const isoTime = z.string().min(1);

// ---------------------------------------------------------------------------------------------
// References (section 4.1 to 4.3). Parsing lives in src/common/tool-discovery/references.ts.
// ---------------------------------------------------------------------------------------------

/** `root` or `ns:<namespace-path>`. */
export const endpointRefSchema = z.string().regex(/^(root|ns:[a-z0-9-]+(\/[a-z0-9-]+)*)$/, 'not an endpoint reference');
/** `root`, `ns:<path>[,<path>...]` or `consumer:llm-bot`. Lenient here; the parser normalises. */
export const configRefSchema = z.string().min(1).max(2000).regex(/^(root|ns:.+|consumer:llm-bot)$/, 'not a configuration reference');
/** `tool:<registry id>` or `adv:<endpoint reference>|<advertised name>`. */
export const selectionRefSchema = z.string().min(1).max(2000).regex(/^(tool:.+|adv:(root|ns:[a-z0-9-]+(\/[a-z0-9-]+)*)\|.+)$/, 'not a selection reference');

// ---------------------------------------------------------------------------------------------
// Configurations (section 4.2)
// ---------------------------------------------------------------------------------------------

export const resolvedConfigurationSchema = z.object({
  ref: z.string(),
  label: z.string(),
  source: z.enum(['inline', 'consumer']),
  endpoints: z.array(endpointRefSchema),
  resolvedAt: isoTime,
  notes: z.object({
    rejected: z.array(z.object({ entry: z.string(), reason: z.string() })),
    collapsed: z.array(z.object({ namespace: z.string(), coveredBy: z.string() })),
    duplicates: z.array(z.string()),
  }),
  consumer: z
    .object({
      id: z.literal('llm-bot'),
      connections: z.array(z.object({ serverName: z.string(), endpoint: endpointRefSchema, status: z.string() })),
    })
    .optional(),
  unavailable: z
    .object({ code: z.enum(['consumer_unreachable', 'consumer_response_invalid']), message: z.string() })
    .optional(),
});
export type ResolvedConfiguration = z.infer<typeof resolvedConfigurationSchema>;

// ---------------------------------------------------------------------------------------------
// Observation (section 4.4)
// ---------------------------------------------------------------------------------------------

export const identityEvidenceSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('endpoint-asserted'),
    toolId: z.string().min(1),
    derivation: derivationSchema,
    registryRecord: z.enum(['found', 'missing']),
  }),
  z.object({
    kind: z.literal('unresolved'),
    reason: z.enum(['no-assertion', 'malformed-assertion']),
  }),
]);
export type IdentityEvidence = z.infer<typeof identityEvidenceSchema>;

export const advertisementSchema = z.object({
  endpoint: endpointRefSchema,
  name: z.string(),
  description: z.string().optional(),
  identity: identityEvidenceSchema,
});
export type Advertisement = z.infer<typeof advertisementSchema>;

export const OBSERVATION_STATES = ['complete', 'partial', 'failed'] as const;
export const observationStateSchema = z.enum(OBSERVATION_STATES);
export type ObservationState = z.infer<typeof observationStateSchema>;

export const endpointObservationSchema = z.object({
  endpoint: endpointRefSchema,
  /** `/mcp` or `/mcp/<namespace>`; never a host or a credential. */
  path: z.string().regex(/^\/mcp(\/[a-z0-9-]+)*$/),
  startedAt: isoTime,
  capturedAt: isoTime,
  durationMs: z.number().int().nonnegative(),
  state: observationStateSchema,
  pages: z.number().int().nonnegative(),
  count: z.number().int().nonnegative(),
  fromCache: z.boolean(),
  error: z
    .object({ code: z.enum(['timeout', 'unauthorized', 'unreachable', 'http', 'protocol']), message: z.string() })
    .optional(),
  advertisements: z.array(advertisementSchema),
});
export type EndpointObservation = z.infer<typeof endpointObservationSchema>;

/** An observation without its advertisement list, as carried in comparison and inspection responses. */
export const observationSummarySchema = endpointObservationSchema.omit({ advertisements: true });
export type ObservationSummary = z.infer<typeof observationSummarySchema>;

// ---------------------------------------------------------------------------------------------
// Comparison (section 4.6)
// ---------------------------------------------------------------------------------------------

export const sidePresenceSchema = z.object({
  state: z.enum(['advertised', 'absent', 'unknown']),
  advertisements: z.array(z.object({ endpoint: endpointRefSchema, name: z.string() })),
});
export type SidePresence = z.infer<typeof sidePresenceSchema>;

export const DIFFERENCES = ['same', 'spelling', 'only-a', 'only-b', 'indeterminate'] as const;
export const differenceSchema = z.enum(DIFFERENCES);
export type Difference = z.infer<typeof differenceSchema>;

export const comparisonRowSchema = z.object({
  /** `tool:<id>` or `name:<advertised name>`; stable across refreshes. */
  key: z.string(),
  identity: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('registry'),
      toolId: z.string(),
      registryRecord: z.enum(['found', 'missing']),
      canonicalName: z.string().optional(),
      source: z.string().optional(),
      status: z.string().optional(),
      namespaces: z.array(z.string()).optional(),
    }),
    z.object({ kind: z.literal('unresolved'), name: z.string() }),
  ]),
  a: sidePresenceSchema,
  b: sidePresenceSchema,
  difference: differenceSchema,
});
export type ComparisonRow = z.infer<typeof comparisonRowSchema>;

export const comparisonSideSchema = z.object({
  configuration: resolvedConfigurationSchema,
  observations: z.array(observationSummarySchema),
});
export type ComparisonSide = z.infer<typeof comparisonSideSchema>;

export const comparisonSummarySchema = z.object({
  same: z.number().int().nonnegative(),
  spelling: z.number().int().nonnegative(),
  onlyA: z.number().int().nonnegative(),
  onlyB: z.number().int().nonnegative(),
  indeterminate: z.number().int().nonnegative(),
  unresolved: z.number().int().nonnegative(),
});
export type ComparisonSummary = z.infer<typeof comparisonSummarySchema>;

export const comparisonSchema = z.object({
  environment: z.string(),
  generatedAt: isoTime,
  sides: z.object({ a: comparisonSideSchema, b: comparisonSideSchema }),
  rows: z.array(comparisonRowSchema),
  summary: comparisonSummarySchema,
  registry: z.object({ available: z.boolean(), snapshotAt: isoTime.optional() }),
});
export type Comparison = z.infer<typeof comparisonSchema>;

// ---------------------------------------------------------------------------------------------
// Catalog and inspection (sections 4.7, 6.4)
// ---------------------------------------------------------------------------------------------

export const catalogRecordSchema = z.object({
  id: z.string(),
  canonicalName: z.string(),
  description: z.string().optional(),
  source: z.string(),
  status: z.string(),
  namespaces: z.array(z.string()),
});
export type CatalogRecord = z.infer<typeof catalogRecordSchema>;

const facetCount = z.object({ value: z.string(), count: z.number().int().nonnegative() });
export const catalogResponseSchema = z.object({
  records: z.array(catalogRecordSchema),
  total: z.number().int().nonnegative(),
  facets: z.object({ namespaces: z.array(facetCount), sources: z.array(facetCount), statuses: z.array(facetCount) }),
  observedNames: z
    .array(z.object({ name: z.string(), endpoint: endpointRefSchema, capturedAt: isoTime, identity: identityEvidenceSchema }))
    .optional(),
  registry: z.object({ snapshotAt: isoTime }),
});
export type CatalogResponse = z.infer<typeof catalogResponseSchema>;

/** Response of `GET /api/v1/tools/configurations` (section 6.4). */
export const configurationsResponseSchema = z.object({
  presets: z.array(resolvedConfigurationSchema),
  /** Every namespace in the registry and each of its ancestors, with the rows that endpoint would carry. */
  namespaces: z.array(z.object({ path: z.string(), toolCount: z.number().int().nonnegative() })),
  /** Whether the registry read behind `namespaces` worked; the presets do not depend on it. */
  registry: z.object({ available: z.boolean(), snapshotAt: isoTime.optional() }),
});
export type ConfigurationsResponse = z.infer<typeof configurationsResponseSchema>;

export const compositionStepViewSchema = z.object({
  id: z.string(),
  kind: z.enum(['call', 'value']),
  call: z.object({ ref: z.string(), toolId: z.string().optional(), found: z.boolean() }).optional(),
  condition: z.unknown().optional(),
  bindings: z.unknown().optional(),
});
export type CompositionStepView = z.infer<typeof compositionStepViewSchema>;

export const INSPECTION_FIELDS = ['description', 'inputSchema', 'outputSchema', 'accessRequirements', 'provenance', 'composition'] as const;
export const fieldStateSchema = z.enum(['present', 'not-recorded', 'unavailable']);

export const inspectionSchema = z.object({
  selection: z.string(),
  resolution: z.enum(['registry-tool', 'unresolved-advertisement', 'not-found']),
  identityEvidence: identityEvidenceSchema.optional(),
  tool: z
    .object({
      id: z.string(),
      canonicalName: z.string(),
      description: z.string().optional(),
      source: z.string(),
      status: z.string(),
      lifecycle: z.unknown().optional(),
      namespaces: z.array(z.string()),
      /**
       * Sprint 381 (BL-015): the namespaces architecture.yaml `toolNamespaces` assigns this row, and why. Absent when
       * admin-ui could not load a valid mapping (the inspector then shows no drift rather than a false one).
       */
      expectedNamespaces: z.array(z.string()).optional(),
      expectedReason: z.enum(['control-plane', 'mapped', 'external', 'no-match', 'ambiguous']).optional(),
      /** `manual`: a person set this row's namespaces; tool-orchestrator's sync reports drift but never rewrites it. */
      namespaceAssignment: z.literal('manual').optional(),
      inputSchema: z.unknown().optional(),
      outputSchema: z.unknown().optional(),
      provenance: z.unknown(),
      accessRequirements: z.unknown(),
      config: z.unknown().optional(),
      health: z.unknown().optional(),
      importedAt: isoTime.optional(),
      lastUpdatedAt: isoTime.optional(),
    })
    .optional(),
  fields: z.record(z.string(), fieldStateSchema),
  advertisements: z.array(
    z.object({ endpoint: endpointRefSchema, name: z.string(), description: z.string().optional(), capturedAt: isoTime, observationState: z.string() }),
  ),
  observations: z.array(observationSummarySchema),
  composition: z
    .object({
      name: z.string(),
      version: z.number().optional(),
      strategy: z.string().optional(),
      relationship: z.literal('declared'),
      steps: z.array(compositionStepViewSchema),
      returns: z.unknown().optional(),
    })
    .optional(),
  missing: z.array(z.enum(['registry-record', 'composition-definition', 'identity'])),
});
export type Inspection = z.infer<typeof inspectionSchema>;

/** Output of the tool-orchestrator read `tool.explain` (section 5.6). */
export const EXPLANATION_REASONS = [
  'not-found',
  'status-not-servable',
  'not-in-namespace',
  'over-cap',
  'duplicate-name',
  'missing-canonical-name',
  'invalid-name',
] as const;
export const explanationSchema = z.object({
  toolId: z.string(),
  endpoint: endpointRefSchema,
  outcome: z.enum(['advertised', 'omitted']),
  advertisedName: z.string().optional(),
  derivation: derivationSchema.optional(),
  reason: z.enum(EXPLANATION_REASONS).optional(),
  detail: z
    .object({
      status: z.string().optional(),
      namespaces: z.array(z.string()).optional(),
      cap: z.number().optional(),
      servable: z.number().optional(),
    })
    .optional(),
  evaluatedAt: isoTime,
});
export type Explanation = z.infer<typeof explanationSchema>;

/** What `GET /api/v1/tools/explanation` answers when the read itself failed: no reason is ever invented (section 6.4). */
export const explanationUnknownSchema = z.object({ outcome: z.literal('unknown'), message: z.string() });
export type ExplanationUnknown = z.infer<typeof explanationUnknownSchema>;
export const explanationResponseSchema = z.union([explanationSchema, explanationUnknownSchema]);

// ---------------------------------------------------------------------------------------------
// Inquiry parameters (section 4.8): one set for the browser URL, the HTTP API and the agent tools
// ---------------------------------------------------------------------------------------------

const flag = z
  .union([z.literal('1'), z.literal('0'), z.literal(1), z.literal(0), z.boolean()])
  .transform((v) => v === '1' || v === 1 || v === true);

export const inquirySchema = z.object({
  env: z.string().min(1).optional(),
  q: z.string().max(200).optional(),
  ns: z.string().max(200).optional(),
  source: registrySourceSchema.optional(),
  status: z.string().max(40).optional(),
  a: configRefSchema.optional(),
  b: configRefSchema.optional(),
  diff: flag.optional(),
  sel: selectionRefSchema.optional(),
  refresh: flag.optional(),
});
export type Inquiry = z.infer<typeof inquirySchema>;

/** Keys of an inquiry in the order they are written to a URL. `refresh` is never written to a link. */
export const INQUIRY_URL_KEYS = ['env', 'q', 'ns', 'source', 'status', 'a', 'b', 'diff', 'sel'] as const;

// ---------------------------------------------------------------------------------------------
// HTTP envelope and session (section 6.4)
// ---------------------------------------------------------------------------------------------

export const API_ERROR_CODES = [
  'unauthenticated',
  'forbidden',
  'invalid_request',
  'environment_mismatch',
  'not_found',
  'catalog_unavailable',
  'upstream_unavailable',
  'internal_error',
] as const;
export const apiErrorSchema = z.object({
  error: z.object({ code: z.enum(API_ERROR_CODES), message: z.string(), details: z.unknown().optional() }),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

export const sessionSchema = z.object({
  authenticated: z.boolean(),
  principal: z
    .object({ uid: z.string(), displayName: z.string().optional(), method: z.enum(['oauth:twitch', 'oauth:discord', 'api-token', 'dev']) })
    .optional(),
  permissions: z.array(z.string()),
  environment: z.string(),
  loginMethods: z.array(z.enum(['twitch', 'discord', 'token'])),
  modules: z.array(z.object({ id: z.string(), title: z.string(), basePath: z.string(), permitted: z.boolean() })),
});
export type Session = z.infer<typeof sessionSchema>;

/** The permission that grants every read of the tools module (decision H3). */
export const TOOL_INSPECT_PERMISSION = 'tool:inspect';
