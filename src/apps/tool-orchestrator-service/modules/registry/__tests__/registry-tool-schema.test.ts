/**
 * Sprint 71 (BL-021): the input schema tool-orchestrator advertises for registry tools.
 * Fixtures mirror rows read from staging's platform_tool_registry (request-log REQ-028): 258 of 259
 * stored the AI SDK `jsonSchema()` wrapper `{ jsonSchema: {...} }`, each with a root `$schema`.
 */
import { advertisedJsonSchema, registryToolInputSchema } from '../registry-tool-schema';

const COUNTER_LIST_ROW = {
  jsonSchema: {
    type: 'object',
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    properties: {
      scopeType: { enum: ['global', 'stream', 'user', 'session', 'custom'], type: 'string' },
      scopeValue: { type: 'string' },
      includeExpired: { type: 'boolean', default: false, description: 'Include expired counters' },
    },
  },
};
const GENERATE_IMAGE_ROW = {
  jsonSchema: {
    type: 'object',
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    required: ['prompt'],
    properties: {
      prompt: { type: 'string', description: 'The descriptive prompt for the image.' },
      aspect_ratio: { enum: ['1:1', '16:9', '9:16'], type: 'string', default: '1:1' },
    },
  },
};
const EMPTY = { type: 'object', properties: {} };

describe('advertisedJsonSchema (BL-021)', () => {
  it('unwraps the stored { jsonSchema } wrapper and drops the root $schema', () => {
    const { schema, fallback } = advertisedJsonSchema(GENERATE_IMAGE_ROW);
    expect(fallback).toBeUndefined();
    expect(schema).toEqual({
      type: 'object',
      required: ['prompt'],
      properties: GENERATE_IMAGE_ROW.jsonSchema.properties,
    });
    expect(schema).not.toHaveProperty('$schema');
  });

  it('accepts a plain stored schema (the composition row shape) and keeps every other keyword', () => {
    const stored = {
      type: 'object',
      required: ['a'],
      additionalProperties: false,
      properties: { a: { type: 'string' }, meta: { type: 'object', additionalProperties: {} }, t: { anyOf: [{ type: 'string' }, { type: 'object' }] } },
    };
    expect(advertisedJsonSchema(stored)).toEqual({ schema: stored });
  });

  it('adds type object and an empty properties map when they are missing', () => {
    expect(advertisedJsonSchema({ jsonSchema: { $schema: 'x' } }).schema).toEqual(EMPTY);
    expect(advertisedJsonSchema({ required: [] }).schema).toEqual({ ...EMPTY, required: [] });
  });

  it.each([
    ['missing', undefined, 'not_an_object'],
    ['null', null, 'not_an_object'],
    ['an array', [], 'not_an_object'],
    ['a string', 'object', 'not_an_object'],
    ['a non-object root type', { type: 'string' }, 'root_type_"string"'],
    ['a list root type', { jsonSchema: { type: ['object', 'null'] } }, 'root_type_["object","null"]'],
    ['a root anyOf', { anyOf: [{ type: 'object' }] }, 'root_anyOf'],
    ['a root $ref', { $ref: '#/$defs/x' }, 'root_$ref'],
    ['non-object properties', { type: 'object', properties: [] }, 'properties_not_an_object'],
  ])('falls back to the empty schema when the stored schema is %s', (_label, stored, reason) => {
    expect(advertisedJsonSchema(stored)).toEqual({ schema: EMPTY, fallback: reason });
  });

  it('never returns a shared object (callers may not mutate the default)', () => {
    const a = advertisedJsonSchema(null).schema;
    (a as any).properties.x = 1;
    expect(advertisedJsonSchema(null).schema).toEqual(EMPTY);
  });
});

describe('registryToolInputSchema (BL-021)', () => {
  it('is a Standard Schema whose JSON Schema is the advertised schema', () => {
    const std = registryToolInputSchema(COUNTER_LIST_ROW)['~standard'];
    expect(std.version).toBe(1);
    expect(std.jsonSchema.input()).toEqual({ type: 'object', properties: COUNTER_LIST_ROW.jsonSchema.properties });
    expect(std.jsonSchema.output()).toEqual(std.jsonSchema.input());
  });

  it('passes every argument object through unchanged, even ones the stored schema would reject', () => {
    const validate = registryToolInputSchema(COUNTER_LIST_ROW)['~standard'].validate;
    const args = { scopeType: 'not-in-enum', extra: { nested: [1] } };
    expect(validate(args)).toEqual({ value: args });
    expect(validate(args).value).toBe(args);
  });
});
