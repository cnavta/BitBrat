/**
 * D3 connect guard for external MCP servers (Sprint 72, BL-006).
 *
 * McpClientManager runs it before every connect to a kind 'external' server (import, watcher
 * reconnect, probe reconnect). It applies import-policy checkConnectTarget with:
 * - the EXTERNAL_MCP_ALLOWED_HOSTS allowlist;
 * - always-denied platform hosts: `*.bitbrat.local`, tool-orchestrator itself, and every known Bit
 *   (name and URL host), supplied fresh on each call;
 * - always-denied platform ADDRESSES: what those exact hosts resolve to (cached briefly), so an
 *   allowlisted third-party name that is re-pointed at a Bit's private IP (DNS rebinding) is refused.
 */

import type { AllowedHostEntry } from '../../../../common/tool-lifecycle-config';
import type { ExternalConnectGuard } from '../../../../common/mcp/client-manager';
import { checkConnectTarget, type HostLookup } from './import-policy';

export const PLATFORM_HOST_PATTERNS = ['*.bitbrat.local'];

export interface ConnectGuardDeps {
  allowedHosts: readonly AllowedHostEntry[];
  /** Exact hostnames of tool-orchestrator and every Bit, evaluated on each call. */
  platformHosts: () => readonly string[];
  lookup: HostLookup;
  /** How long resolved platform addresses are reused (default 60 s). */
  addressCacheMs?: number;
  now?: () => number;
}

export function createExternalConnectGuard(deps: ConnectGuardDeps): ExternalConnectGuard {
  const cacheMs = deps.addressCacheMs ?? 60_000;
  const now = deps.now ?? (() => Date.now());
  let cache: { key: string; at: number; addresses: Set<string> } | undefined;

  async function platformAddresses(hosts: readonly string[]): Promise<Set<string>> {
    const key = [...hosts].sort().join(',');
    if (cache && cache.key === key && now() - cache.at < cacheMs) return cache.addresses;
    const addresses = new Set<string>();
    await Promise.all(hosts.map(async (h) => {
      try {
        for (const a of await deps.lookup(h)) addresses.add(a);
      } catch {
        // A platform host that does not resolve here cannot be reached through it either.
      }
    }));
    cache = { key, at: now(), addresses };
    return addresses;
  }

  return async (url: string) => {
    const hosts = [...new Set(deps.platformHosts().map((h) => h.toLowerCase()).filter(Boolean))];
    const result = await checkConnectTarget(url, {
      allowedHosts: deps.allowedHosts,
      deniedHosts: [...PLATFORM_HOST_PATTERNS, ...hosts],
      deniedAddresses: await platformAddresses(hosts),
      lookup: deps.lookup,
    });
    return result.ok ? { ok: true as const } : { ok: false as const, code: result.error.code, message: result.error.message };
  };
}
