/**
 * Endpoint helpers shared by the routes and the inspection service (Sprint 75).
 */
import { parseEndpointRef, type EndpointRef } from '../../../../common/tool-discovery/references';
import type { ResolvedConfiguration } from '../../../../types/tool-workbench';

/** The distinct endpoints of several configurations, in first-seen order: each is observed once per request. */
export function distinctEndpoints(configurations: readonly ResolvedConfiguration[]): EndpointRef[] {
  const seen = new Map<string, EndpointRef>();
  for (const configuration of configurations) {
    for (const endpoint of configuration.endpoints) {
      const parsed = parseEndpointRef(endpoint);
      if (parsed.ok && !seen.has(endpoint)) seen.set(endpoint, parsed.value);
    }
  }
  return [...seen.values()];
}
