/**
 * External MCP import policy (Sprint 72, BL-004).
 * Decisions: planning/sprint-72-5vrcoa/execution-plan.md D2 (transport), D3 (network), D4 (server name),
 * D5 (tool identity), D6 (per-tool validation and caps), D7 (credentials by reference).
 *
 * Pure: the only I/O is the injected DNS `lookup`. Every rejection is a D1 error code plus a message
 * that never contains a secret value. The policy holds independently of the gateway: anyone who can
 * reach the bus could publish an import request.
 *
 * `checkConnectTarget` (the network part) is exported separately because the MCP client must run it
 * on EVERY connect (import, watcher reconnect after a restart, probe reconnect), not only at import
 * time, so a DNS change after import cannot redirect the connection (D3).
 */

import {
  validateMcpImportRequestPayload,
  type McpImportErrorCode,
  type McpImportRequestPayloadV1,
  type McpImportToolResult,
} from '../../../../types/events';
import type { AllowedHostEntry } from '../../../../common/tool-lifecycle-config';
import { advertisedJsonSchema } from '../registry/registry-tool-schema';

// ---------------------------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------------------------

export interface PolicyError {
  code: McpImportErrorCode;
  message: string;
}

export type PolicyResult<T> = { ok: true; value: T } | { ok: false; error: PolicyError };

const ok = <T>(value: T): PolicyResult<T> => ({ ok: true, value });
const fail = <T = never>(code: McpImportErrorCode, message: string): PolicyResult<T> => ({ ok: false, error: { code, message } });

// ---------------------------------------------------------------------------------------------
// Constants (D4, D6, D7)
// ---------------------------------------------------------------------------------------------

export const EXTERNAL_SERVER_NAME_PATTERN = /^ext-[a-z0-9][a-z0-9-]{0,40}$/;
export const EXTERNAL_SECRET_REF_PATTERN = /^EXTERNAL_MCP_[A-Z0-9_]+$/;
export const EXTERNAL_TOOL_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
export const EXTERNAL_TOOL_SCHEMA_MAX_BYTES = 16 * 1024;
export const EXTERNAL_TOOL_DESCRIPTION_MAX_CHARS = 1024;
/**
 * Holding namespace of imported tools: `external/<server>` (sprint 381; was `external`). The architecture.yaml
 * toolNamespaces mapping can move a tool into a capability namespace instead.
 */
export const EXTERNAL_TOOL_NAMESPACE = 'external';
/** Value of service_registry `kind` for imported servers. */
export const EXTERNAL_SERVER_KIND = 'external';

/** Per-tool skip reasons reported in `McpImportToolResult.reason` as `<CODE>: <detail>`. */
export type ToolSkipCode = 'FILTERED' | 'NOT_FOUND' | 'INVALID_NAME' | 'INVALID_SCHEMA' | 'CONFLICT' | 'UNCHANGED';

// ---------------------------------------------------------------------------------------------
// Transport (D2)
// ---------------------------------------------------------------------------------------------

/** McpClientManager's label for its Streamable HTTP client. */
export type ClientTransport = 'sse';

export function checkTransport(transport: unknown): PolicyResult<ClientTransport> {
  if (transport === 'streamable-http' || transport === 'sse') return ok('sse');
  if (transport === 'stdio') {
    return fail('UNSUPPORTED_TRANSPORT', 'stdio is not supported: only remote MCP servers over Streamable HTTP can be imported');
  }
  return fail('INVALID_REQUEST', "transport must be 'streamable-http' (or its alias 'sse')");
}

// ---------------------------------------------------------------------------------------------
// Network (D3)
// ---------------------------------------------------------------------------------------------

/** Resolves a hostname to every address it has (A and AAAA). Injected; production uses dns.lookup(all). */
export type HostLookup = (hostname: string) => Promise<string[]>;

export interface ConnectTargetOptions {
  allowedHosts: readonly AllowedHostEntry[];
  /**
   * Hosts that are never allowed, even when allowlisted: tool-orchestrator itself and every Bit. Exact
   * names or `*.domain` patterns (e.g. `*.bitbrat.local`), case-insensitive. Supplied by the caller.
   */
  deniedHosts: readonly string[];
  lookup: HostLookup;
  /** Optional resolved addresses of tool-orchestrator and the Bits; a target resolving to one is denied. */
  deniedAddresses?: ReadonlySet<string>;
}

export interface ConnectTarget {
  /** Normalized URL (WHATWG href). */
  url: string;
  /** Lowercase hostname without a trailing dot; IPv6 literals keep their brackets. */
  host: string;
  port: number;
  /** Addresses the hostname resolved to (the literal itself for an IP host). */
  addresses: string[];
}

function normalizeHost(hostname: string): string {
  const h = hostname.toLowerCase();
  return h.endsWith('.') ? h.slice(0, -1) : h;
}

function hostMatches(host: string, pattern: string): boolean {
  const p = normalizeHost(pattern.trim());
  if (p.startsWith('*.')) {
    const base = p.slice(2);
    return host.length > base.length && host.endsWith(`.${base}`);
  }
  return host === p;
}

function allowlisted(host: string, port: number, entries: readonly AllowedHostEntry[]): boolean {
  return entries.some((e) => {
    const hostOk = e.wildcard ? host.length > e.host.length && host.endsWith(`.${e.host}`) : host === e.host;
    return hostOk && (e.port === undefined || e.port === port);
  });
}

function parseIPv4(s: string): number[] | null {
  const m = s.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((p) => p <= 255) ? parts : null;
}

/** Parses an IPv6 address (no brackets, optional zone, optional trailing dotted IPv4) into 8 hextets. */
function parseIPv6(input: string): number[] | null {
  let s = input.toLowerCase();
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  if (!/^[0-9a-f:.]+$/.test(s) || !s.includes(':')) return null;
  // A trailing dotted IPv4 (::ffff:127.0.0.1) becomes its two hextets (::ffff:7f00:1).
  const lastColon = s.lastIndexOf(':');
  const last = s.slice(lastColon + 1);
  if (last.includes('.')) {
    const v4 = parseIPv4(last);
    if (!v4) return null;
    s = `${s.slice(0, lastColon + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const toHextets = (part: string): number[] | null => {
    if (part === '') return [];
    const groups = part.split(':');
    if (groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
    return groups.map((g) => parseInt(g, 16));
  };
  const head = toHextets(halves[0]);
  const rest = halves.length === 2 ? toHextets(halves[1]) : [];
  if (!head || !rest) return null;
  const total = head.length + rest.length;
  if (halves.length === 1) return total === 8 ? head : null;
  if (total > 7) return null;
  return [...head, ...new Array(8 - total).fill(0), ...rest];
}

/** Why an IPv4 address is always denied, or null. */
function deniedIPv4(p: number[]): string | null {
  if (p[0] === 127) return 'loopback';
  if (p[0] === 0) return 'unspecified';
  if (p[0] === 169 && p[1] === 254) return 'link-local/metadata';
  return null;
}

/**
 * Why an address literal is always denied (D3), or null when it may be used. Covers loopback
 * (127.0.0.0/8, ::1), unspecified (0.0.0.0/8, ::), link-local and cloud metadata (169.254.0.0/16,
 * fe80::/10), and the IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d) forms of those.
 * Private ranges are allowed: an allowlisted server on the platform network has a private address.
 */
export function deniedAddressReason(address: string): string | null {
  const raw = address.startsWith('[') && address.endsWith(']') ? address.slice(1, -1) : address;
  const v4 = parseIPv4(raw);
  if (v4) return deniedIPv4(v4);
  const v6 = parseIPv6(raw);
  if (!v6) return null;
  if (v6.every((h) => h === 0)) return 'unspecified';
  if (v6.slice(0, 7).every((h) => h === 0) && v6[7] === 1) return 'loopback';
  if ((v6[0] & 0xffc0) === 0xfe80) return 'link-local';
  const mapped = v6.slice(0, 5).every((h) => h === 0) && v6[5] === 0xffff;
  const compatible = v6.slice(0, 6).every((h) => h === 0);
  if (mapped || compatible) {
    const embedded = [v6[6] >> 8, v6[6] & 0xff, v6[7] >> 8, v6[7] & 0xff];
    const reason = deniedIPv4(embedded);
    if (reason) return `${mapped ? 'IPv4-mapped' : 'IPv4-compatible'} ${reason}`;
  }
  return null;
}

function isIpLiteral(host: string): boolean {
  return parseIPv4(host) !== null || (host.startsWith('[') && host.endsWith(']'));
}

/**
 * Network check for one connection target (D3). Runs on import and on every later connect.
 * Order: URL shape → scheme → no userinfo → always-denied names → literal address → allowlist →
 * DNS resolution (every address checked).
 */
export async function checkConnectTarget(rawUrl: string, opts: ConnectTargetOptions): Promise<PolicyResult<ConnectTarget>> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return fail('INVALID_REQUEST', 'url is not a valid absolute URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return fail('URL_NOT_ALLOWED', `scheme ${url.protocol.replace(/:$/, '')} is not allowed (http or https only)`);
  }
  if (url.username || url.password) {
    return fail('INVALID_REQUEST', 'credentials in the URL are not allowed; use auth.secretRef');
  }
  const host = normalizeHost(url.hostname);
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;

  if (host === 'localhost' || host.endsWith('.localhost')) {
    return fail('URL_NOT_ALLOWED', `host ${host} is always denied (loopback)`);
  }
  if (opts.deniedHosts.some((p) => hostMatches(host, p))) {
    return fail('URL_NOT_ALLOWED', `host ${host} is a platform service and is always denied`);
  }
  const literalReason = deniedAddressReason(host);
  if (literalReason) return fail('URL_NOT_ALLOWED', `address ${host} is always denied (${literalReason})`);

  if (opts.allowedHosts.length === 0) {
    return fail('URL_NOT_ALLOWED', 'EXTERNAL_MCP_ALLOWED_HOSTS is empty: every import is denied');
  }
  if (!allowlisted(host, port, opts.allowedHosts)) {
    return fail('URL_NOT_ALLOWED', `host ${host}:${port} is not in EXTERNAL_MCP_ALLOWED_HOSTS`);
  }

  let addresses: string[];
  if (isIpLiteral(host)) {
    addresses = [host.replace(/^\[|\]$/g, '')];
  } else {
    try {
      addresses = await opts.lookup(host);
    } catch (err) {
      return fail('CONNECTION_FAILED', `could not resolve ${host}: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (addresses.length === 0) return fail('CONNECTION_FAILED', `could not resolve ${host}: no addresses`);
  }
  for (const address of addresses) {
    const reason = deniedAddressReason(address);
    if (reason) return fail('URL_NOT_ALLOWED', `host ${host} resolves to ${address}, which is always denied (${reason})`);
    if (opts.deniedAddresses?.has(address)) {
      return fail('URL_NOT_ALLOWED', `host ${host} resolves to ${address}, an address of a platform service`);
    }
  }
  return ok({ url: url.href, host, port, addresses });
}

// ---------------------------------------------------------------------------------------------
// Server name (D4)
// ---------------------------------------------------------------------------------------------

export interface ExistingServerRecord {
  /** service_registry `kind`; 'external' for imported servers, absent for Bits and manual records. */
  kind?: string;
}

/**
 * Name rules for an import. A name equal to tool-orchestrator's own or held by a non-external record
 * fails with NAME_CONFLICT (so `llm-bot` reports the conflict, not just the pattern); any other name
 * outside `^ext-[a-z0-9][a-z0-9-]{0,40}$` fails with INVALID_REQUEST. An existing external record of
 * the same name is a re-import (D9) and is allowed.
 */
export function checkServerName(name: string, selfName: string, existing: ExistingServerRecord | null | undefined): PolicyResult<string> {
  if (name === selfName) return fail('NAME_CONFLICT', `${name} is tool-orchestrator's own name`);
  if (existing && existing.kind !== EXTERNAL_SERVER_KIND) {
    return fail('NAME_CONFLICT', `${name} is already registered by a non-external server`);
  }
  if (!EXTERNAL_SERVER_NAME_PATTERN.test(name)) {
    return fail('INVALID_REQUEST', `serverName must match ${EXTERNAL_SERVER_NAME_PATTERN.source} (external servers use the ext- prefix)`);
  }
  return ok(name);
}

// ---------------------------------------------------------------------------------------------
// Credentials (D7)
// ---------------------------------------------------------------------------------------------

export interface CredentialPlan {
  secretRef: string;
  /** Persisted on the server record; the existing `${VAR}` interpolation resolves it at connect time. */
  env: { Authorization: string };
}

/**
 * Credentials by reference only. `secretRef` must be an EXTERNAL_MCP_* name (INVALID_REQUEST otherwise,
 * so other secrets such as DATABASE_URL can never be referenced or probed) and must be set in
 * tool-orchestrator's environment (SECRET_NOT_FOUND otherwise). Only the reference is ever returned.
 */
export function checkCredentials(
  auth: McpImportRequestPayloadV1['auth'],
  env: Record<string, string | undefined>,
): PolicyResult<CredentialPlan | undefined> {
  if (!auth) return ok(undefined);
  if (!EXTERNAL_SECRET_REF_PATTERN.test(auth.secretRef)) {
    return fail('INVALID_REQUEST', `auth.secretRef must match ${EXTERNAL_SECRET_REF_PATTERN.source}`);
  }
  const value = env[auth.secretRef];
  if (value === undefined || value.trim() === '') {
    return fail('SECRET_NOT_FOUND', `${auth.secretRef} is not set in tool-orchestrator's environment`);
  }
  return ok({ secretRef: auth.secretRef, env: { Authorization: `Bearer \${${auth.secretRef}}` } });
}

// ---------------------------------------------------------------------------------------------
// Request → import plan
// ---------------------------------------------------------------------------------------------

export interface ImportPolicyContext extends ConnectTargetOptions {
  /** tool-orchestrator's service name. */
  selfName: string;
  /** service_registry record with the requested name, or null when there is none. */
  existing: ExistingServerRecord | null;
  /** tool-orchestrator's environment (only presence of auth.secretRef is checked). */
  env: Record<string, string | undefined>;
}

export interface ImportPlan {
  serverName: string;
  /** Requested label ('streamable-http' or 'sse'). */
  requestedTransport: 'streamable-http' | 'sse';
  /** McpClientManager transport for the record. */
  transport: ClientTransport;
  target: ConnectTarget;
  auth?: CredentialPlan;
  toolFilter?: string[];
  requiredRoles: string[];
  /** True when an external record with this name already exists (D9 refresh). */
  reimport: boolean;
}

/**
 * Validates an import request against D2–D7 and returns the normalized plan. Order: payload shape
 * (INVALID_REQUEST, including env/headers/command/args) → action → transport → name → credentials →
 * network. The order puts the cheap, non-network checks first and never resolves DNS for a request
 * that would be rejected anyway.
 */
export async function evaluateImportRequest(payload: unknown, ctx: ImportPolicyContext): Promise<PolicyResult<ImportPlan>> {
  const shape = validateMcpImportRequestPayload(payload);
  if (!shape.ok) return fail('INVALID_REQUEST', shape.reason);
  const req = shape.value;
  if (req.action !== 'import') return fail('INVALID_REQUEST', `action ${req.action} is not an import`);

  const transport = checkTransport(req.transport);
  if (!transport.ok) return transport;
  const name = checkServerName(req.serverName, ctx.selfName, ctx.existing);
  if (!name.ok) return name;
  const creds = checkCredentials(req.auth, ctx.env);
  if (!creds.ok) return creds;
  const target = await checkConnectTarget(req.url as string, ctx);
  if (!target.ok) return target;

  return ok({
    serverName: name.value,
    requestedTransport: req.transport as 'streamable-http' | 'sse',
    transport: transport.value,
    target: target.value,
    ...(creds.value && { auth: creds.value }),
    ...(req.options?.toolFilter && { toolFilter: [...new Set(req.options.toolFilter)] }),
    requiredRoles: [...new Set(req.options?.requiredRoles ?? [])],
    reimport: !!ctx.existing,
  });
}

// ---------------------------------------------------------------------------------------------
// Tools (D5, D6)
// ---------------------------------------------------------------------------------------------

/** A tool as listed by the external server. */
export interface DiscoveredTool {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

/** A tool that passed validation, with its D5 identity. */
export interface ValidatedTool {
  name: string;
  /** Registry id `mcp:<server>/<tool>`. */
  id: string;
  /** `<server>.<tool>`. */
  canonicalName: string;
  /**
   * The name MCP clients and the LLM see: the canonical name `<server>.<tool>` (sprint 381), unless the
   * toolNamespaces mapping gives the tool an `as:` name.
   */
  exposedName: string;
  namespaces: string[];
  description: string;
  /** Normalized JSON Schema (as served by tool-orchestrator). */
  inputSchema: Record<string, unknown>;
}

export interface ToolSelection {
  tools: ValidatedTool[];
  /** One result per skipped tool or unknown filter name (status 'skipped', reason `<CODE>: detail`). */
  skipped: McpImportToolResult[];
}

export function externalToolIdentity(serverName: string, toolName: string): Pick<ValidatedTool, 'id' | 'canonicalName' | 'exposedName' | 'namespaces'> {
  const canonicalName = `${serverName}.${toolName}`;
  return {
    id: `mcp:${serverName}/${toolName}`,
    canonicalName,
    exposedName: canonicalName,
    namespaces: [`${EXTERNAL_TOOL_NAMESPACE}/${serverName}`],
  };
}

const skip = (name: string, code: ToolSkipCode, detail: string): McpImportToolResult => ({
  name, status: 'skipped', reason: `${code}: ${detail}`,
});

/**
 * Applies D6 to the server's tool list: filter first (unknown filter names → NOT_FOUND), then
 * per-tool name and schema validation (invalid tools are skipped, the rest import), descriptions cut
 * at 1024 characters, then the caps: no tool left → NO_TOOLS_MATCHED; more than `maxTools` →
 * TOO_MANY_TOOLS. Duplicate names from the server keep the first occurrence.
 */
export function selectTools(
  serverName: string,
  discovered: readonly DiscoveredTool[],
  opts: { toolFilter?: readonly string[]; maxTools: number },
): PolicyResult<ToolSelection> {
  const skipped: McpImportToolResult[] = [];
  const seen = new Set<string>();
  const unique = discovered.filter((t) => {
    const name = typeof t?.name === 'string' ? t.name : '';
    if (seen.has(name)) return false;
    seen.add(name);
    return true;
  });

  let candidates = unique;
  if (opts.toolFilter) {
    const wanted = new Set(opts.toolFilter);
    for (const t of unique) if (!wanted.has(t.name)) skipped.push(skip(String(t.name), 'FILTERED', 'not in toolFilter'));
    for (const name of wanted) if (!seen.has(name)) skipped.push(skip(name, 'NOT_FOUND', 'the server does not offer this tool'));
    candidates = unique.filter((t) => wanted.has(t.name));
  }

  const tools: ValidatedTool[] = [];
  for (const t of candidates) {
    const name = String(t.name ?? '');
    if (!EXTERNAL_TOOL_NAME_PATTERN.test(name)) {
      skipped.push(skip(name || '(unnamed)', 'INVALID_NAME', `name must match ${EXTERNAL_TOOL_NAME_PATTERN.source}`));
      continue;
    }
    const schemaError = invalidSchemaReason(t.inputSchema);
    if (schemaError) {
      skipped.push(skip(name, 'INVALID_SCHEMA', schemaError));
      continue;
    }
    const description = typeof t.description === 'string' ? t.description : '';
    tools.push({
      name,
      ...externalToolIdentity(serverName, name),
      description: description.length > EXTERNAL_TOOL_DESCRIPTION_MAX_CHARS ? description.slice(0, EXTERNAL_TOOL_DESCRIPTION_MAX_CHARS) : description,
      inputSchema: advertisedJsonSchema(t.inputSchema).schema,
    });
  }

  if (tools.length === 0) {
    return fail('NO_TOOLS_MATCHED', opts.toolFilter
      ? 'no valid tool matched toolFilter'
      : 'the server offers no valid tools');
  }
  if (tools.length > opts.maxTools) {
    return fail('TOO_MANY_TOOLS', `${tools.length} tools would be imported; the limit is ${opts.maxTools} (MCP_IMPORT_MAX_TOOLS). Use toolFilter`);
  }
  return ok({ tools, skipped });
}

/** Why an inputSchema cannot be imported, or null (D6: object root, ≤ 16 KB, passes serving normalization). */
function invalidSchemaReason(schema: unknown): string | null {
  if (schema === undefined || schema === null || typeof schema !== 'object' || Array.isArray(schema)) {
    return 'inputSchema must be a JSON Schema object';
  }
  let size: number;
  try {
    size = Buffer.byteLength(JSON.stringify(schema), 'utf8');
  } catch {
    return 'inputSchema is not serializable';
  }
  if (size > EXTERNAL_TOOL_SCHEMA_MAX_BYTES) return `inputSchema is ${size} bytes; the limit is ${EXTERNAL_TOOL_SCHEMA_MAX_BYTES}`;
  const { fallback } = advertisedJsonSchema(schema);
  if (fallback) return `inputSchema is not a plain object schema (${fallback})`;
  if ((schema as Record<string, unknown>).type !== 'object') return "inputSchema root must have type 'object'";
  return null;
}
