/**
 * `GET /api/v1/tools/configurations` (technical-architecture.md 6.4): the presets (`root`, `consumer:llm-bot`) and the
 * namespaces of the registry with tool counts.
 */
import type { Router } from 'express';
import { configurationsResponseSchema, inquirySchema } from '../../../../../types/tool-workbench';
import { namespaceCounts } from '../catalog';
import type { ToolsServices } from '../services';
import type { AdminUiSettings } from '../../../config';
import { assertEnvironment, callerOf, parseQuery, route, sendJson } from './common';

const querySchema = inquirySchema.pick({ env: true, refresh: true });

export function registerConfigurationsRoute(router: Router, settings: AdminUiSettings, services: ToolsServices): void {
  router.get(
    '/configurations',
    route(async (req, res) => {
      const query = parseQuery(querySchema, req);
      assertEnvironment(settings, query.env);
      const who = callerOf(res);
      const [presets, snapshot] = await Promise.all([services.configurations.presets(), services.registry.get(who, query.refresh === true)]);
      sendJson(res, configurationsResponseSchema, {
        presets,
        namespaces: snapshot.available ? namespaceCounts(snapshot.rows) : [],
        registry: snapshot.available ? { available: true, snapshotAt: snapshot.snapshotAt } : { available: false },
      });
    }),
  );
}
