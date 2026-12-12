/** Permission helpers of admin-ui (Sprint 75, technical-architecture.md 7.1). */
import type { AdminModule } from '../modules/module';

/** Every permission a module needs: what the dev auto-grant gives, and what an operator listed in ADMIN_UI_OPERATORS gets. */
export function allModulePermissions(modules: AdminModule[]): string[] {
  return [...new Set(modules.map((m) => m.permission))];
}
