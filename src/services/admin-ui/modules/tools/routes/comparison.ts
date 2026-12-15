/**
 * `GET /api/v1/tools/comparison?a=&b=` (technical-architecture.md 3.3, 4.6 and 6.4): what two configurations really
 * advertise, side by side.
 *
 * The flow: resolve both configurations, read the registry snapshot, observe every distinct endpoint once, compare.
 * It never fails because an endpoint failed: that endpoint's observation is `failed` (or `partial`), the other
 * endpoints are still compared, and presence on the affected side is `unknown`, not `absent`. It never fails because the
 * registry could not be read either: `registry.available` is false and every assertion has `registryRecord: missing`.
 */
import type { Router } from 'express';
import { compareObservations } from '../../../../../common/tool-discovery/compare';
import { configRefSchema, comparisonSchema, inquirySchema, type EndpointObservation, type ResolvedConfiguration } from '../../../../../types/tool-workbench';
import type { AdminUiSettings } from '../../../config';
import type { ToolsServices } from '../services';
import { distinctEndpoints } from '../endpoints';
import { assertEnvironment, callerOf, parseConfigParam, parseQuery, route, sendJson } from './common';

// `diff` belongs to the inquiry (the browser URL and the agent tools share it) but filters rows in the client only:
// the response always carries every row so the summary and the identity of each row stay stable.
const querySchema = inquirySchema.pick({ env: true, diff: true, refresh: true }).extend({ a: configRefSchema, b: configRefSchema });

export function registerComparisonRoute(router: Router, settings: AdminUiSettings, services: ToolsServices): void {
  router.get(
    '/comparison',
    route(async (req, res) => {
      const query = parseQuery(querySchema, req);
      assertEnvironment(settings, query.env);
      // Both references are checked before any upstream call.
      const refA = parseConfigParam(query.a, 'a');
      const refB = parseConfigParam(query.b, 'b');

      const who = callerOf(res);
      const refresh = query.refresh === true;
      const [snapshot, configurationA, configurationB] = await Promise.all([
        services.registry.get(who, refresh),
        services.configurations.resolve(refA),
        services.configurations.resolve(refB),
      ]);

      // An endpoint named by both sides is observed once per request, also when `refresh` bypasses the cache.
      const observed = await services.observer.observeMany(distinctEndpoints([configurationA, configurationB]), {
        registryIds: snapshot.available ? snapshot.ids : null,
        refresh,
      });
      const byEndpoint = new Map(observed.map((o) => [o.endpoint, o]));
      const side = (configuration: ResolvedConfiguration) => ({
        configuration,
        observations: configuration.endpoints.flatMap((e): EndpointObservation[] => {
          const o = byEndpoint.get(e);
          return o ? [o] : [];
        }),
      });

      const comparison = compareObservations({
        environment: settings.environment,
        generatedAt: new Date().toISOString(),
        a: side(configurationA),
        b: side(configurationB),
        registry: snapshot.available
          ? { available: true, snapshotAt: snapshot.snapshotAt, rows: snapshot.rows }
          : { available: false, rows: [] },
      });
      sendJson(res, comparisonSchema, comparison);
    }),
  );
}
