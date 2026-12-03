/**
 * Input schemas for registry tools that tool-orchestrator serves over MCP (Sprint 71, BL-020/BL-021).
 *
 * Registry tools are tools of other Bits, aggregated from platform_tool_registry. Their MCP registration
 * needs an input schema for two reasons:
 * - BL-020: @modelcontextprotocol/server 2.0.0 calls a tool registered without one as `(ctx)` only, and
 *   `ctx` carries no arguments. With a schema it calls `(args, ctx)`.
 * - BL-021: MCP clients show their model the schema from tools/list. llm-bot's own registry lookup
 *   never matches the exposed names (they changed in Sprint 68), so an empty schema meant the LLM saw
 *   no parameters and called every tool with `{}`.
 *
 * So the schema advertises the tool's stored JSON Schema, but validates nothing: the source Bit
 * validates the arguments, and a stale stored schema must not reject a call the Bit would accept.
 */

/** A Standard Schema (the shape the MCP SDK accepts as `inputSchema`) that advertises JSON Schema. */
export interface AdvertisedInputSchema {
  '~standard': {
    version: 1;
    vendor: string;
    validate: (value: unknown) => { value: unknown };
    jsonSchema: { input: () => Record<string, unknown>; output: () => Record<string, unknown> };
  };
}

/** Advertised when the stored schema is missing or unusable: an object with no listed parameters (fresh each call). */
const emptyInputSchema = (): Record<string, unknown> => ({ type: 'object', properties: {} });

/** Root keywords that make a schema something other than one plain object (MCP and OpenAI need that). */
const ROOT_COMBINATORS = ['anyOf', 'oneOf', 'allOf', 'not', 'if', '$ref'];

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The JSON Schema to advertise for a stored registry `inputSchema`, and why it fell back if it did.
 * - Unwraps `{ jsonSchema: {...} }`: the importer stored the AI SDK `jsonSchema()` wrapper, not the schema.
 * - Drops the root `$schema` (metadata; some providers reject unknown root keywords).
 * - Requires a plain object root (`type` absent or `"object"`, no root combinators); otherwise the
 *   empty schema is advertised and the tool still works, just without listed parameters.
 */
export function advertisedJsonSchema(stored: unknown): { schema: Record<string, unknown>; fallback?: string } {
  const raw = isPlainObject(stored) && isPlainObject(stored.jsonSchema) ? stored.jsonSchema : stored;
  if (!isPlainObject(raw)) return { schema: emptyInputSchema(), fallback: 'not_an_object' };
  const { $schema: _metaSchema, ...rest } = raw;
  if (rest.type !== undefined && rest.type !== 'object') {
    return { schema: emptyInputSchema(), fallback: `root_type_${JSON.stringify(rest.type)}` };
  }
  const combinator = ROOT_COMBINATORS.find((k) => k in rest);
  if (combinator) return { schema: emptyInputSchema(), fallback: `root_${combinator}` };
  if (rest.properties !== undefined && !isPlainObject(rest.properties)) {
    return { schema: emptyInputSchema(), fallback: 'properties_not_an_object' };
  }
  return { schema: { ...rest, type: 'object', properties: rest.properties ?? {} } };
}

/**
 * MCP `inputSchema` for a registry tool: lists the stored JSON Schema in tools/list and passes every
 * argument object through unchanged (no validation here).
 */
export function registryToolInputSchema(stored: unknown): AdvertisedInputSchema {
  const { schema } = advertisedJsonSchema(stored);
  return {
    '~standard': {
      version: 1,
      vendor: 'bitbrat-registry',
      validate: (value: unknown) => ({ value }),
      jsonSchema: { input: () => schema, output: () => schema },
    },
  };
}
