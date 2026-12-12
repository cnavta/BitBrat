/**
 * `GET /api/v1/tools/catalog` (technical-architecture.md 6.4): the registry as a searchable list.
 *
 * `observedNames` answers "which registry record is this advertised name?": when a configuration (`a` or `b`) and a
 * fragment `q` are given, the advertisements of that configuration's endpoints whose name contains `q` are listed with
 * their endpoint, capture time and identity evidence.
 */
import type { Router } from 'express';
import { z } from 'zod';
import { parseEndpointRef, type ConfigRef, type EndpointRef } from '../../../../../common/tool-discovery/references';
import { catalogResponseSchema, inquirySchema, type CatalogResponse } from '../../../../../types/tool-workbench';
import type { AdminUiSettings } from '../../../config';
import { ApiError } from '../../../http/errors';
import { buildFacets, DEFAULT_LIMIT, MAX_LIMIT, normalizeNamespaceFilter, queryCatalog } from '../catalog';
import { ConfigurationRefError } from '../configurations';
import type { ToolsServices } from '../services';
import { assertEnvironment, callerOf, parseConfigParam, parseQuery, route, sendJson } from './common';

const querySchema = inquirySchema
  .pick({ env: true, q: true, ns: true, source: true, status: true, a: true, b: true, refresh: true })
  .extend({
    // A larger limit is capped, not refused; zero, negative and non-numeric values are 400.
    limit: z.coerce.number().int().min(1).transform((n) => Math.min(n, MAX_LIMIT)).default(DEFAULT_LIMIT),
    offset: z.coerce.number().int().min(0).default(0),
  });

export function registerCatalogRoute(router: Router, settings: AdminUiSettings, services: ToolsServices): void {
  router.get(
    '/catalog',
    route(async (req, res) => {
      const query = parseQuery(querySchema, req);
      assertEnvironment(settings, query.env);

      let ns: string | undefined;
      if (query.ns !== undefined && query.ns.trim() !== '') {
        const normalized = normalizeNamespaceFilter(query.ns);
        if (normalized === null) {
          throw new ApiError('invalid_request', 'The namespace filter is not a valid namespace path', [{ path: 'ns', message: 'not a valid namespace path' }]);
        }
        ns = normalized;
      }
      const q = query.q?.trim() || undefined;
      // Validate both references before any upstream call, so a bad `b` does not cost a registry read.
      const configRefs = [query.a !== undefined ? parseConfigParam(query.a, 'a') : undefined, query.b !== undefined ? parseConfigParam(query.b, 'b') : undefined];

      const who = callerOf(res);
      const refresh = query.refresh === true;
      const snapshot = await services.registry.get(who, refresh);
      if (!snapshot.available) {
        // Not "no match": the registry could not be read (UIS discover.failure).
        throw new ApiError('catalog_unavailable', 'The tool registry could not be read', { code: snapshot.error.code });
      }

      const { records, total } = queryCatalog(snapshot.rows, { q, ns, source: query.source, status: query.status?.trim() || undefined, limit: query.limit, offset: query.offset });
      const body: CatalogResponse = {
        records,
        total,
        facets: buildFacets(snapshot.rows),
        registry: { snapshotAt: snapshot.snapshotAt },
      };

      if (q !== undefined && configRefs.some((c) => c !== undefined)) {
        body.observedNames = await observedNames(services, q, configRefs, snapshot.ids, refresh);
      }
      sendJson(res, catalogResponseSchema, body);
    }),
  );
}

async function observedNames(
  services: ToolsServices,
  q: string,
  configRefs: Array<ConfigRef | undefined>,
  registryIds: ReadonlySet<string>,
  refresh: boolean,
): Promise<NonNullable<CatalogResponse['observedNames']>> {
  const needle = q.toLowerCase();
  const endpoints = new Map<string, EndpointRef>();
  for (const ref of configRefs) {
    if (ref === undefined) continue;
    let resolved;
    try {
      resolved = await services.configurations.resolve(ref);
    } catch (err) {
      if (err instanceof ConfigurationRefError) throw new ApiError('invalid_request', err.message);
      throw err;
    }
    for (const e of resolved.endpoints) {
      const parsed = parseEndpointRef(e);
      if (parsed.ok) endpoints.set(e, parsed.value);
    }
  }
  const observations = await services.observer.observeMany([...endpoints.values()], { registryIds, refresh });
  const out: NonNullable<CatalogResponse['observedNames']> = [];
  for (const o of observations) {
    for (const ad of o.advertisements) {
      if (ad.name.toLowerCase().includes(needle)) out.push({ name: ad.name, endpoint: o.endpoint, capturedAt: o.capturedAt, identity: ad.identity });
    }
  }
  out.sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : x.endpoint < y.endpoint ? -1 : x.endpoint > y.endpoint ? 1 : 0));
  return out;
}
