/**
 * The collaborators of the tools module, built once per mounted module (Sprint 75, technical-architecture.md 6.2).
 * Tests replace any of them through `overrides`.
 */
import { EndpointObserver } from './observer';
import { OrchestratorClient } from './orchestrator-client';
import { RegistrySnapshotService } from './registry-snapshot';
import { ConfigurationResolver } from './configurations';
import { InspectionService } from './inspection';
import type { AdminModuleDeps } from '../module';
import { Bit } from '../../../../common/base-server';
import { loadToolNamespaces } from '../../../../common/tool-namespaces/load';
import type { NamespaceResolver } from '../../../../common/tool-namespaces/resolver';

export interface ToolsServices {
  client: OrchestratorClient;
  observer: EndpointObserver;
  registry: RegistrySnapshotService;
  configurations: ConfigurationResolver;
  inspection: InspectionService;
  /** Sprint 381 (BL-015): the architecture.yaml tool namespace mapping; `null` when it is missing or invalid. */
  namespaces: Pick<NamespaceResolver, 'resolve'> | null;
}

/** The mapping from architecture.yaml, or null (logged) when it is missing or invalid: no expectation beats a false one. */
function loadNamespaces(logger: AdminModuleDeps['logger']): Pick<NamespaceResolver, 'resolve'> | null {
  const loaded = loadToolNamespaces(Bit.loadArchitectureYaml());
  if (loaded.status === 'ok') return loaded.resolver;
  logger.warn('admin_ui.tool_namespaces_unavailable', { status: loaded.status, issues: loaded.issues.slice(0, 20), effect: 'the inspector shows no expected namespaces' });
  return null;
}

export function createToolsServices(deps: AdminModuleDeps, overrides: Partial<ToolsServices> = {}): ToolsServices {
  const { settings, logger } = deps;
  const client =
    overrides.client ??
    new OrchestratorClient({ baseUrl: settings.toolOrchestratorUrl, mcpToken: settings.mcpAuthToken, timeoutMs: settings.observeTimeoutMs });
  const observer = overrides.observer ?? new EndpointObserver({ transport: client, ttlMs: settings.observationTtlMs, logger });
  const registry = overrides.registry ?? new RegistrySnapshotService({ client, ttlMs: settings.registryTtlMs, logger });
  const configurations = overrides.configurations ?? new ConfigurationResolver({ llmBotUrl: settings.llmBotUrl, logger });
  const namespaces = overrides.namespaces !== undefined ? overrides.namespaces : loadNamespaces(logger);
  return {
    client,
    observer,
    registry,
    configurations,
    namespaces,
    inspection: overrides.inspection ?? new InspectionService({ client, observer, registry, configurations, ...(namespaces && { namespaces }) }),
  };
}
