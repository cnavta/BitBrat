/**
 * The 'tools' module: the tool workbench (Sprint 75, technical-architecture.md 6.4).
 * Routes are added by BL-015 (configurations, catalog), BL-016 (comparison), BL-017 (inspection) and
 * BL-018 (explanation); this item registers the module so the session route lists it.
 */
import { TOOL_INSPECT_PERMISSION } from '../../../../types/tool-workbench';
import type { AdminModule } from '../module';

export const toolsModule: AdminModule = {
  id: 'tools',
  title: 'Tool workbench',
  basePath: '/tools',
  permission: TOOL_INSPECT_PERMISSION,
  registerRoutes() {
    // Routes arrive in BL-015 to BL-018.
  },
};
