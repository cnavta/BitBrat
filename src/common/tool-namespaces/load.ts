/**
 * Builds the namespace resolver from a parsed architecture.yaml (sprint-381, BL-007).
 *
 * Fail closed: when the section is missing or invalid, the resolver maps nothing, so every functional tool lands in
 * `unassigned/<origin>` (and `bit.*` in `fleet/<origin>`); the caller logs the issues. It never throws.
 */
import { ToolNamespacesSchema, validateToolNamespaces, type ToolNamespaceIssue, type ToolNamespaces } from './contract';
import { createNamespaceResolver, type NamespaceResolver } from './resolver';

export interface LoadedToolNamespaces {
  resolver: NamespaceResolver;
  /** The validated section, or `undefined` when it is missing or invalid. */
  section?: ToolNamespaces;
  services: string[];
  /** `missing`: no architecture document or no section; `invalid`: see `issues`. */
  status: 'ok' | 'missing' | 'invalid';
  issues: ToolNamespaceIssue[];
}

export function loadToolNamespaces(architecture: unknown): LoadedToolNamespaces {
  const doc = (architecture && typeof architecture === 'object' ? architecture : {}) as Record<string, unknown>;
  const servicesObj = doc.services && typeof doc.services === 'object' ? (doc.services as Record<string, unknown>) : {};
  const services = Object.keys(servicesObj);
  const empty = (status: LoadedToolNamespaces['status'], issues: ToolNamespaceIssue[] = []): LoadedToolNamespaces => ({
    resolver: createNamespaceResolver(undefined, { services }),
    services,
    status,
    issues,
  });

  if (doc.toolNamespaces === undefined) return empty('missing');
  const parsed = ToolNamespacesSchema.safeParse(doc.toolNamespaces);
  if (!parsed.success) {
    return empty(
      'invalid',
      parsed.error.issues.map((i) => ({ path: ['toolNamespaces', ...i.path.map(String)].join('.'), message: i.message })),
    );
  }
  const issues = validateToolNamespaces(parsed.data, { services });
  if (issues.length > 0) return empty('invalid', issues);
  return { resolver: createNamespaceResolver(parsed.data, { services }), section: parsed.data, services, status: 'ok', issues: [] };
}
