/**
 * `GET /api/v1/tools/explanation?tool=&endpoint=` (technical-architecture.md 5.6 and 6.4): why a registry tool is, or is
 * not, advertised on an endpoint. The answer is tool-orchestrator's own read, `tool.advertisement.explain`, passed on
 * unchanged. admin-ui never works out a reason itself: when the read fails (or answers in a shape it does not
 * recognise) the route answers 200 with `{ outcome: 'unknown', message }`, so the browser can say "unknown" instead of
 * showing a cause nobody established.
 */
import type { Router } from 'express';
import { z } from 'zod';
import { formatEndpointRef, parseEndpointRef } from '../../../../../common/tool-discovery/references';
import { explanationSchema, inquirySchema, type ExplanationUnknown } from '../../../../../types/tool-workbench';
import type { Logger } from '../../../../../common/logging';
import type { AdminUiSettings } from '../../../config';
import { ApiError } from '../../../http/errors';
import { OrchestratorError } from '../orchestrator-client';
import type { ToolsServices } from '../services';
import { assertEnvironment, callerOf, parseQuery, route } from './common';

const MAX_TOOL_ID_LENGTH = 500;

const querySchema = inquirySchema.pick({ env: true }).extend({
  tool: z.string().min(1).max(MAX_TOOL_ID_LENGTH),
  endpoint: z.string().min(1).max(500),
});

export function registerExplanationRoute(router: Router, settings: AdminUiSettings, services: ToolsServices, logger: Pick<Logger, 'warn'>): void {
  router.get(
    '/explanation',
    route(async (req, res) => {
      const query = parseQuery(querySchema, req);
      assertEnvironment(settings, query.env);
      const endpoint = parseEndpointRef(query.endpoint);
      if (!endpoint.ok) throw new ApiError('invalid_request', endpoint.error, [{ path: 'endpoint', message: endpoint.error }]);

      const unknown = (message: string): ExplanationUnknown => ({ outcome: 'unknown', message: `The explanation could not be read: ${message}` });
      let body: unknown;
      try {
        const payload = await services.client.callTool(
          'tool.advertisement.explain',
          { toolId: query.tool, endpoint: formatEndpointRef(endpoint.value) },
          callerOf(res),
        );
        // Pass the orchestrator's answer on as it is, but only when it is a recognisable explanation.
        body = explanationSchema.safeParse(payload).success ? payload : unknown('tool-orchestrator answered in an unexpected form');
      } catch (err) {
        // The message of an OrchestratorError is fixed text: no host, port, credential or upstream wording.
        body = unknown(err instanceof OrchestratorError ? err.message : 'tool-orchestrator could not be asked');
        logger.warn('admin_ui.explanation_unavailable', { code: err instanceof OrchestratorError ? err.code : 'unexpected' });
      }
      res.status(200).json(body);
    }),
  );
}
