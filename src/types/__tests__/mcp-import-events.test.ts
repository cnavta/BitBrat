import * as fs from 'fs';
import * as path from 'path';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import {
  INTERNAL_MCP_IMPORT_REQUESTED_V1,
  INTERNAL_MCP_IMPORT_COMPLETED_V1,
  INTERNAL_MCP_IMPORT_FAILED_V1,
  MCP_IMPORT_REQUESTED_TYPE,
  MCP_IMPORT_COMPLETED_TYPE,
  MCP_IMPORT_FAILED_TYPE,
  MCP_IMPORT_ERROR_CODES,
  McpImportRequestedEvent,
  McpImportCompletedEvent,
  McpImportFailedEvent,
  validateMcpImportRequestPayload,
  isMcpImportRequestPayloadV1,
  isInternalEventV2Envelope,
  isMcpImportRequestedEvent,
  isMcpImportCompletedEvent,
  isMcpImportFailedEvent,
} from '../events';

const repoRoot = path.resolve(__dirname, '../../..');
const schema = JSON.parse(
  fs.readFileSync(path.join(repoRoot, 'documentation/schemas/mcp-import-event.v1.json'), 'utf8'),
);
const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);
const validateSchema = ajv.compile(schema);

const ts = '2026-12-04T15:00:00.000Z';

function envelope<T extends string>(type: T, payload: Record<string, unknown>) {
  return {
    v: '2' as const,
    correlationId: 'c0ffee00-0000-4000-8000-000000000001',
    traceId: 'trace-1',
    type,
    ingress: { ingressAt: ts, source: 'api-gateway', connector: 'api' as const },
    identity: { external: { id: 'brat-cli:import', platform: 'api-gateway' } },
    egress: { destination: 'internal.api.egress.v1.gw-1', type: 'chat' as const, connector: 'api' as const },
    payload,
    routing: { stage: 'initial' as const, slip: [], history: [] },
  };
}

const importPayload = {
  action: 'import',
  serverName: 'ext-fixture',
  transport: 'streamable-http',
  url: 'https://mcp.example.com/mcp',
  auth: { type: 'bearer', secretRef: 'EXTERNAL_MCP_FIXTURE_TOKEN' },
  options: { toolFilter: ['echo', 'add'], requiredRoles: ['admin'], autoUpdate: false },
  client: { source: 'brat-cli', version: '0.53.0' },
};

const requestedBy = { principal: 'user-42', connectionUserId: 'brat-cli:import', clientSource: 'brat-cli' };

describe('MCP import contract constants (Sprint 72, BL-002)', () => {
  it('uses the approved topic names and event types (D1)', () => {
    expect(INTERNAL_MCP_IMPORT_REQUESTED_V1).toBe('internal.mcp.import.requested.v1');
    expect(INTERNAL_MCP_IMPORT_COMPLETED_V1).toBe('internal.mcp.import.completed.v1');
    expect(INTERNAL_MCP_IMPORT_FAILED_V1).toBe('internal.mcp.import.failed.v1');
    expect(MCP_IMPORT_REQUESTED_TYPE).toBe('mcp.import.requested.v1');
    expect(MCP_IMPORT_COMPLETED_TYPE).toBe('mcp.import.completed.v1');
    expect(MCP_IMPORT_FAILED_TYPE).toBe('mcp.import.failed.v1');
  });

  it('has the fixed error-code set, including FORBIDDEN and EXPIRED', () => {
    expect([...MCP_IMPORT_ERROR_CODES]).toEqual([
      'INVALID_REQUEST', 'FORBIDDEN', 'EXPIRED', 'UNSUPPORTED_TRANSPORT', 'URL_NOT_ALLOWED', 'NAME_CONFLICT',
      'SECRET_NOT_FOUND', 'CONNECTION_FAILED', 'TIMEOUT', 'NO_TOOLS_MATCHED', 'TOO_MANY_TOOLS', 'NOT_FOUND',
      'NOT_EXTERNAL', 'INTERNAL_ERROR',
    ]);
  });

  it('keeps the schema error-code enum in sync with the TypeScript list', () => {
    expect(schema.definitions.failedPayload.properties.error.properties.code.enum).toEqual([...MCP_IMPORT_ERROR_CODES]);
  });
});

describe('mcp.import.requested.v1 payload guard', () => {
  it.each([
    ['a full import request', importPayload],
    ['a minimal import request (sse alias)', { serverName: 'ext-a', transport: 'sse', url: 'http://a.example:8080/mcp' }],
    ['a removal with only serverName', { action: 'remove', serverName: 'ext-a' }],
    ['stdio (shape-valid; rejected later as UNSUPPORTED_TRANSPORT)', { serverName: 'ext-a', transport: 'stdio', url: 'x' }],
  ])('accepts %s (guard and JSON schema)', (_label, payload) => {
    expect(validateMcpImportRequestPayload(payload)).toEqual(expect.objectContaining({ ok: true }));
    const event = envelope(MCP_IMPORT_REQUESTED_TYPE, payload);
    expect(isMcpImportRequestedEvent(event)).toBe(true);
    expect(validateSchema(event)).toBe(true);
  });

  it("defaults action to 'import' without mutating the input", () => {
    const input = { serverName: 'ext-a', transport: 'streamable-http', url: 'https://a.example/mcp' };
    const result = validateMcpImportRequestPayload(input);
    expect(result).toEqual({ ok: true, value: { ...input, action: 'import' } });
    expect(input).not.toHaveProperty('action');
  });

  it.each([
    ['command', { ...importPayload, command: '/bin/sh' }, /command/],
    ['args', { ...importPayload, args: ['-c', 'id'] }, /args/],
    ['env', { ...importPayload, env: { OPENAI_API_KEY: 'x' } }, /env/],
    ['headers', { ...importPayload, headers: { Authorization: 'Bearer x' } }, /headers/],
    ['connectionConfig (TA shape)', { ...importPayload, connectionConfig: { command: 'x' } }, /connectionConfig/],
    ['autoUpdate true in options', { ...importPayload, options: { autoUpdate: true } }, /autoUpdate/],
    ['top-level autoUpdate', { ...importPayload, autoUpdate: false }, /autoUpdate/],
    ['client-declared requestedBy', { ...importPayload, requestedBy }, /requestedBy/],
    ['an unknown field', { ...importPayload, priority: 1 }, /unknown field/],
    ['env inside options', { ...importPayload, options: { env: { A: 'b' } } }, /options\.env/],
    ['an unknown option', { ...importPayload, options: { retries: 3 } }, /unknown option/],
    ['a literal secret in auth', { ...importPayload, auth: { type: 'bearer', secretRef: 'EXTERNAL_MCP_X', token: 'abc' } }, /secretRef/],
    ['non-bearer auth', { ...importPayload, auth: { type: 'basic', secretRef: 'EXTERNAL_MCP_X' } }, /bearer/],
    ['auth without secretRef', { ...importPayload, auth: { type: 'bearer' } }, /secretRef/],
    ['a bad action', { ...importPayload, action: 'upsert' }, /action/],
    ['a missing serverName', { transport: 'sse', url: 'http://a/mcp' }, /serverName/],
    ['an overlong serverName', { ...importPayload, serverName: 'ext-' + 'a'.repeat(61) }, /serverName/],
    ['a bad transport', { ...importPayload, transport: 'websocket' }, /transport/],
    ['import without transport', { serverName: 'ext-a', url: 'http://a/mcp' }, /transport is required/],
    ['import without url', { serverName: 'ext-a', transport: 'sse' }, /url is required/],
    ['a non-string url', { ...importPayload, url: 42 }, /url/],
    ['a non-array toolFilter', { ...importPayload, options: { toolFilter: 'echo' } }, /toolFilter/],
    ['an empty toolFilter entry', { ...importPayload, options: { toolFilter: ['echo', ''] } }, /toolFilter/],
    ['too many requiredRoles', { ...importPayload, options: { requiredRoles: Array(257).fill('r') } }, /requiredRoles/],
    ['an unknown client source', { ...importPayload, client: { source: 'admin-api' } }, /client\.source/],
    ['an unknown client field', { ...importPayload, client: { source: 'brat-cli', userId: 'x' } }, /client field/],
  ])('rejects %s (guard and JSON schema)', (_label, payload, reason) => {
    const result = validateMcpImportRequestPayload(payload);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toMatch(reason);
    const event = envelope(MCP_IMPORT_REQUESTED_TYPE, payload as Record<string, unknown>);
    expect(isMcpImportRequestedEvent(event)).toBe(false);
    expect(validateSchema(event)).toBe(false);
  });

  it.each([
    ['null', null],
    ['an array', [importPayload]],
    ['a string', 'ext-a'],
    ['a whitespace-only serverName', { ...importPayload, serverName: '   ' }],
  ])('rejects %s', (_label, payload) => {
    expect(isMcpImportRequestPayloadV1(payload)).toBe(false);
  });
});

describe('InternalEventV2 envelope guard', () => {
  const valid = envelope(MCP_IMPORT_REQUESTED_TYPE, importPayload);

  it('accepts the envelope api-gateway builds for a plain frame', () => {
    const typed: McpImportRequestedEvent = { ...valid, payload: { serverName: 'ext-a', transport: 'sse', url: 'http://a/mcp' } };
    expect(isInternalEventV2Envelope(valid)).toBe(true);
    expect(isMcpImportRequestedEvent(typed)).toBe(true);
  });

  it.each([
    ['a v1 body', { ...valid, v: '1' }],
    ['a plain JSON Sprint 71-style body', { v: '1', eventType: 'requested', correlationId: 'x', serverName: 'ext-a' }],
    ['a missing correlationId', { ...valid, correlationId: '' }],
    ['a missing ingress', { ...valid, ingress: undefined }],
    ['ingress without ingressAt', { ...valid, ingress: { source: 'api-gateway', connector: 'api' } }],
    ['a missing identity.external', { ...valid, identity: {} }],
    ['identity.external without platform', { ...valid, identity: { external: { id: 'u' } } }],
    ['a missing egress', { ...valid, egress: undefined }],
    ['routing without slip', { ...valid, routing: { stage: 'initial', history: [] } }],
    ['a missing routing', { ...valid, routing: undefined }],
  ])('rejects %s (guard and JSON schema)', (_label, value) => {
    expect(isInternalEventV2Envelope(value)).toBe(false);
    expect(isMcpImportRequestedEvent(value)).toBe(false);
    expect(validateSchema(value)).toBe(false);
  });

  it('rejects a valid envelope of another type', () => {
    expect(isMcpImportRequestedEvent({ ...valid, type: 'chat.message.v1' })).toBe(false);
    expect(validateSchema({ ...valid, type: 'chat.message.v1' })).toBe(false);
  });
});

describe('mcp.import.completed.v1 and mcp.import.failed.v1', () => {
  const completed: McpImportCompletedEvent = {
    ...envelope(MCP_IMPORT_COMPLETED_TYPE, {}),
    routing: { stage: 'reaction', slip: [], history: [] },
    annotations: [{ id: 'a1', kind: 'mcp.import.result', source: 'tool-orchestrator', createdAt: ts }],
    payload: {
      action: 'import',
      serverName: 'ext-fixture',
      tools: [
        { name: 'echo', exposedName: 'external.ext-fixture.echo', status: 'registered' },
        { name: 'add', exposedName: 'external.ext-fixture.add', status: 'updated' },
        { name: 'shell', status: 'skipped', reason: 'not in toolFilter' },
        { name: 'old', status: 'removed', reason: 'no longer offered by the server' },
      ],
      summary: { registered: 1, updated: 1, skipped: 1, removed: 1 },
      requestedBy: { principal: 'user-42', connectionUserId: 'brat-cli:import', clientSource: 'brat-cli' },
    },
  };

  const failed: McpImportFailedEvent = {
    ...envelope(MCP_IMPORT_FAILED_TYPE, {}),
    routing: { stage: 'reaction', slip: [], history: [] },
    payload: {
      action: 'import',
      serverName: 'ext-fixture',
      error: { code: 'URL_NOT_ALLOWED', message: 'host mcp.example.com is not in EXTERNAL_MCP_ALLOWED_HOSTS' },
      requestedBy: { principal: 'anonymous', connectionUserId: 'brat-dev-mcp:chat' },
    },
  };

  it('accepts a valid completed event (guard and JSON schema)', () => {
    expect(isMcpImportCompletedEvent(completed)).toBe(true);
    expect(validateSchema(completed)).toBe(true);
  });

  it.each(MCP_IMPORT_ERROR_CODES.map((code) => [code]))('accepts a failed event with code %s', (code) => {
    const event = { ...failed, payload: { ...failed.payload, error: { code, message: 'x' } } };
    expect(isMcpImportFailedEvent(event)).toBe(true);
    expect(validateSchema(event)).toBe(true);
  });

  it('accepts a failed event with an empty serverName (request had none)', () => {
    const event = { ...failed, payload: { ...failed.payload, action: 'import' as const, serverName: '', error: { code: 'INVALID_REQUEST' as const, message: 'serverName missing' } } };
    expect(isMcpImportFailedEvent(event)).toBe(true);
    expect(validateSchema(event)).toBe(true);
  });

  it.each([
    ['an unknown tool status', { ...completed.payload, tools: [{ name: 'echo', status: 'imported' }] }],
    ['a negative summary count', { ...completed.payload, summary: { ...completed.payload.summary, skipped: -1 } }],
    ['a missing summary.removed', { ...completed.payload, summary: { registered: 1, updated: 0, skipped: 0 } }],
    ['a missing requestedBy', { ...completed.payload, requestedBy: undefined }],
    ['requestedBy without principal', { ...completed.payload, requestedBy: { connectionUserId: 'x' } }],
    ['an empty serverName', { ...completed.payload, serverName: '' }],
  ])('rejects a completed event with %s (guard and JSON schema)', (_label, payload) => {
    const event = { ...completed, payload };
    expect(isMcpImportCompletedEvent(event)).toBe(false);
    expect(validateSchema(event)).toBe(false);
  });

  it.each([
    ['an unknown error code', { ...failed.payload, error: { code: 'BOOM', message: 'x' } }],
    ['an empty error message', { ...failed.payload, error: { code: 'TIMEOUT', message: '' } }],
    ['a missing error', { ...failed.payload, error: undefined }],
    ['a bad action', { ...failed.payload, action: 'sync' }],
  ])('rejects a failed event with %s (guard and JSON schema)', (_label, payload) => {
    const event = { ...failed, payload };
    expect(isMcpImportFailedEvent(event)).toBe(false);
    expect(validateSchema(event)).toBe(false);
  });

  it('does not accept one outcome type as the other', () => {
    expect(isMcpImportFailedEvent({ ...completed, type: MCP_IMPORT_FAILED_TYPE })).toBe(false);
    expect(isMcpImportCompletedEvent({ ...failed, type: MCP_IMPORT_COMPLETED_TYPE })).toBe(false);
  });
});
