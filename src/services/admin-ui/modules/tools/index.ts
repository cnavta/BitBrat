/**
 * The 'tools' module: the tool workbench (Sprint 75, technical-architecture.md 6.4).
 * Routes: configurations and catalog (BL-015), comparison (BL-016), inspection (BL-017), explanation (BL-018).
 */
import { TOOL_INSPECT_PERMISSION } from '../../../../types/tool-workbench';
import type { AdminModule } from '../module';
import { registerCatalogRoute } from './routes/catalog';
import { registerComparisonRoute } from './routes/comparison';
import { registerConfigurationsRoute } from './routes/configurations';
import { registerExplanationRoute } from './routes/explanation';
import { registerInspectionRoute } from './routes/inspection';
import { createToolsServices, type ToolsServices } from './services';

/** Builds the module. Tests pass `overrides` to replace the orchestrator client, observer, registry or resolver. */
export function createToolsModule(overrides: Partial<ToolsServices> = {}): AdminModule {
  return {
    id: 'tools',
    title: 'Tool workbench',
    basePath: '/tools',
    permission: TOOL_INSPECT_PERMISSION,
    registerRoutes(router, deps) {
      const services = createToolsServices(deps, overrides);
      registerConfigurationsRoute(router, deps.settings, services);
      registerCatalogRoute(router, deps.settings, services);
      registerComparisonRoute(router, deps.settings, services);
      registerInspectionRoute(router, deps.settings, services);
      registerExplanationRoute(router, deps.settings, services, deps.logger);
    },
  };
}

export const toolsModule: AdminModule = createToolsModule();
