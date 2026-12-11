/**
 * Reference grammars of the tool workbench (Sprint 75, technical-architecture.md sections 4.1 to 4.3).
 *
 * Three kinds of string identify an inquiry: an endpoint (`root`, `ns:<path>`), a configuration
 * (`root`, `ns:<list>`, `consumer:llm-bot`) and a selection (`tool:<id>`, `adv:<endpoint>|<name>`).
 * These pure functions parse and format them. Nothing outside a validated namespace path can reach
 * an outbound URL: a caller-supplied URL or host name is rejected here.
 */
import { NAMESPACE_PATTERN, parseNamespaceList, type ParsedNamespaces } from '../mcp/namespace-endpoints';

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

const fail = <T>(error: string): ParseResult<T> => ({ ok: false, error });
const ok = <T>(value: T): ParseResult<T> => ({ ok: true, value });

const MAX_REF_LENGTH = 2000;
const MAX_NAMESPACE_LENGTH = 200;

// ---------------------------------------------------------------------------------------------
// Endpoint reference
// ---------------------------------------------------------------------------------------------

export type EndpointRef = { kind: 'root' } | { kind: 'namespace'; path: string };

export const ROOT_ENDPOINT = 'root';

/** `root` or `ns:<namespace-path>`. The path must already be normalised (lowercase, no stray slashes). */
export function parseEndpointRef(raw: string): ParseResult<EndpointRef> {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_REF_LENGTH) return fail('endpoint reference is empty or too long');
  if (raw === ROOT_ENDPOINT) return ok({ kind: 'root' });
  if (!raw.startsWith('ns:')) return fail('endpoint reference must be "root" or "ns:<namespace-path>"');
  const path = raw.slice(3);
  if (path.length > MAX_NAMESPACE_LENGTH || !NAMESPACE_PATTERN.test(path)) {
    return fail('namespace path must be lowercase letters, digits or hyphens, in segments separated by single slashes');
  }
  return ok({ kind: 'namespace', path });
}

export function formatEndpointRef(ref: EndpointRef): string {
  return ref.kind === 'root' ? ROOT_ENDPOINT : `ns:${ref.path}`;
}

/** Request path on tool-orchestrator: `/mcp` or `/mcp/<namespace-path>`. */
export function endpointRequestPath(ref: EndpointRef): string {
  return ref.kind === 'root' ? '/mcp' : `/mcp/${ref.path}`;
}

export function namespaceEndpoint(path: string): string {
  return `ns:${path}`;
}

// ---------------------------------------------------------------------------------------------
// Configuration reference
// ---------------------------------------------------------------------------------------------

export type ConfigRef =
  | { kind: 'root' }
  | { kind: 'namespaces'; parsed: ParsedNamespaces }
  | { kind: 'consumer'; id: 'llm-bot' };

/** `root`, `ns:<path>[,<path>...]` or `consumer:llm-bot`. An `ns:` list goes through `parseNamespaceList`. */
export function parseConfigRef(raw: string): ParseResult<ConfigRef> {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_REF_LENGTH) return fail('configuration reference is empty or too long');
  if (raw === 'root') return ok({ kind: 'root' });
  if (raw === 'consumer:llm-bot') return ok({ kind: 'consumer', id: 'llm-bot' });
  if (raw.startsWith('consumer:')) return fail('unknown consumer; only "consumer:llm-bot" exists');
  if (raw.startsWith('ns:')) {
    const parsed = parseNamespaceList(raw.slice(3));
    if (parsed.namespaces.length === 0) return fail('the namespace list has no valid entry');
    return ok({ kind: 'namespaces', parsed });
  }
  return fail('configuration reference must be "root", "ns:<list>" or "consumer:llm-bot"');
}

/** Normalised string form: namespaces lowercased, de-duplicated and collapsed, in first-seen order. */
export function formatConfigRef(ref: ConfigRef): string {
  switch (ref.kind) {
    case 'root':
      return 'root';
    case 'consumer':
      return `consumer:${ref.id}`;
    case 'namespaces':
      return `ns:${ref.parsed.namespaces.join(',')}`;
  }
}

/** Endpoints of an inline configuration; `consumer` references are resolved by admin-ui from the consumer itself. */
export function inlineConfigEndpoints(ref: Exclude<ConfigRef, { kind: 'consumer' }>): string[] {
  return ref.kind === 'root' ? [ROOT_ENDPOINT] : ref.parsed.namespaces.map(namespaceEndpoint);
}

// ---------------------------------------------------------------------------------------------
// Selection reference
// ---------------------------------------------------------------------------------------------

export type SelectionRef =
  | { kind: 'tool'; toolId: string }
  | { kind: 'adv'; endpoint: EndpointRef; name: string };

/** `tool:<registry id>` or `adv:<endpoint reference>|<advertised name>` (split on the first `|`). */
export function parseSelectionRef(raw: string): ParseResult<SelectionRef> {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_REF_LENGTH) return fail('selection reference is empty or too long');
  if (raw.startsWith('tool:')) {
    const toolId = raw.slice(5);
    if (toolId.trim() === '') return fail('selection "tool:" needs a registry ID');
    return ok({ kind: 'tool', toolId });
  }
  if (raw.startsWith('adv:')) {
    const rest = raw.slice(4);
    const bar = rest.indexOf('|');
    if (bar < 0) return fail('selection "adv:" needs "<endpoint>|<advertised name>"');
    const endpoint = parseEndpointRef(rest.slice(0, bar));
    if (!endpoint.ok) return fail(endpoint.error);
    const name = rest.slice(bar + 1);
    if (name === '') return fail('selection "adv:" needs an advertised name');
    return ok({ kind: 'adv', endpoint: endpoint.value, name });
  }
  return fail('selection reference must start with "tool:" or "adv:"');
}

export function formatSelectionRef(ref: SelectionRef): string {
  return ref.kind === 'tool' ? `tool:${ref.toolId}` : `adv:${formatEndpointRef(ref.endpoint)}|${ref.name}`;
}
