/**
 * Sprint 75 (BL-013): AuthService and the token stores moved to src/common/auth/api-token-auth.ts so admin-ui
 * shares them. Re-exported here so every existing import keeps working.
 */
export * from '../../common/auth/api-token-auth';

/** Connection ids that the local-only dev auto-grant applies to (Sprint 39 prefixes). */
export const DEV_AUTO_GRANT_PREFIXES = ['brat-dev-mcp:', 'dev-tools:'] as const;

/**
 * Sprint 72 (D15f): permissions the local-only API_GATEWAY_DEV_AUTO_GRANT adds for a connection id.
 * Restores only the Sprint 39 dev grant (event:inject) and NEVER grants mcp:import.
 */
export function devAutoGrantPermissions(connectionUserId: string): string[] {
  return DEV_AUTO_GRANT_PREFIXES.some((p) => connectionUserId.startsWith(p)) ? ['event:inject'] : [];
}
