/**
 * `GET /api/v1/tools/inspection?sel=` (technical-architecture.md 4.7 and 6.4): the registry record behind a selection,
 * where it is advertised, and (for a composition) its declared steps. `a` and `b` narrow the endpoints inspected.
 */
import type { Router } from 'express';
import { parseSelectionRef } from '../../../../../common/tool-discovery/references';
import { inquirySchema, inspectionSchema, selectionRefSchema } from '../../../../../types/tool-workbench';
import type { AdminUiSettings } from '../../../config';
import { ApiError } from '../../../http/errors';
import type { ToolsServices } from '../services';
import { assertEnvironment, callerOf, parseConfigParam, parseQuery, route, sendJson } from './common';

const querySchema = inquirySchema.pick({ env: true, a: true, b: true, refresh: true }).extend({ sel: selectionRefSchema });

export function registerInspectionRoute(router: Router, settings: AdminUiSettings, services: ToolsServices): void {
  router.get(
    '/inspection',
    route(async (req, res) => {
      const query = parseQuery(querySchema, req);
      assertEnvironment(settings, query.env);
      const parsed = parseSelectionRef(query.sel);
      if (!parsed.ok) throw new ApiError('invalid_request', parsed.error, [{ path: 'sel', message: parsed.error }]);
      // Configuration references are checked before any upstream call.
      const a = query.a !== undefined ? parseConfigParam(query.a, 'a') : undefined;
      const b = query.b !== undefined ? parseConfigParam(query.b, 'b') : undefined;

      const inspection = await services.inspection.inspect({
        selectionRaw: query.sel,
        selection: parsed.value,
        ...(a && { a }),
        ...(b && { b }),
        refresh: query.refresh === true,
        who: callerOf(res),
      });
      sendJson(res, inspectionSchema, inspection);
    }),
  );
}
