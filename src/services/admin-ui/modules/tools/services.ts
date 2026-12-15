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

export interface ToolsServices {
  client: OrchestratorClient;
  observer: EndpointObserver;
  registry: RegistrySnapshotService;
  configurations: ConfigurationResolver;
  inspection: InspectionService;
}

export function createToolsServices(deps: AdminModuleDeps, overrides: Partial<ToolsServices> = {}): ToolsServices {
  const { settings, logger } = deps;
  const client =
    overrides.client ??
    new OrchestratorClient({ baseUrl: settings.toolOrchestratorUrl, mcpToken: settings.mcpAuthToken, timeoutMs: settings.observeTimeoutMs });
  const observer = overrides.observer ?? new EndpointObserver({ transport: client, ttlMs: settings.observationTtlMs, logger });
  const registry = overrides.registry ?? new RegistrySnapshotService({ client, ttlMs: settings.registryTtlMs, logger });
  const configurations = overrides.configurations ?? new ConfigurationResolver({ llmBotUrl: settings.llmBotUrl, logger });
  return {
    client,
    observer,
    registry,
    configurations,
    inspection: overrides.inspection ?? new InspectionService({ client, observer, registry, configurations }),
  };
}
