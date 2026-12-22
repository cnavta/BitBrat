/**
 * Sprint 384 (BL-003): does each deployed container stay up?
 *
 * `docker compose up -d` succeeds as soon as the containers are started. A service that exits a moment later was
 * reported as deployed (admin-ui, sprint 381: down for 9 hours after "20 succeeded").
 */

export interface ContainerRow {
  Service?: string;
  State?: string;
  Health?: string;
  ExitCode?: number;
}

export interface StartFailure {
  service: string;
  reason: string;
}

export interface StartCheckTiming {
  /** Watch at least this long, so an exit shortly after the start is seen. */
  observeMs: number;
  /** Stop waiting for a health check after this. Generated checks report unhealthy after about 50 s. */
  deadlineMs: number;
  pollMs: number;
}

export const DEFAULT_START_CHECK_TIMING: StartCheckTiming = { observeMs: 15_000, deadlineMs: 120_000, pollMs: 5_000 };

/** Builds only the shared image (`profiles: [build-only]`); its container is expected to exit. */
const NOT_A_SERVICE = 'bitbrat-base';

export class ContainerStartError extends Error {
  readonly name = 'ContainerStartError';
  constructor(readonly failures: StartFailure[]) {
    super(`Not running after the deploy: ${failures.map((f) => `${f.service} (${f.reason})`).join(', ')}`);
  }
}

/** `docker compose ps --format json`: one object per line, or one array in older versions. */
export function parseComposePs(stdout: string): ContainerRow[] {
  const text = stdout.trim();
  if (!text) return [];
  try {
    return text.startsWith('[') ? JSON.parse(text) : text.split('\n').filter((l) => l.trim().startsWith('{')).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

/** Names of the variables Compose replaced by an empty string. Names only: values never appear in the message. */
export function parseUnsetVariables(stderr: string): string[] {
  return [...new Set([...stderr.matchAll(/The \\?"([A-Za-z_][A-Za-z0-9_]*)\\?" variable is not set/g)].map((m) => m[1]))].sort();
}

function problemOf(row: ContainerRow | undefined): { reason: string; final: boolean } | null {
  if (!row) return { reason: 'no container was created', final: true };
  if (row.State === 'exited' || row.State === 'dead') return { reason: `${row.State} with code ${row.ExitCode ?? 'unknown'}`, final: true };
  if (row.State !== 'running') return { reason: `state is ${row.State || 'unknown'}`, final: false };
  if (row.Health === 'unhealthy') return { reason: 'health check fails', final: false };
  if (row.Health === 'starting') return { reason: 'health check has not passed yet', final: false };
  return null;
}

/**
 * Watches the services until each is up, or known to have failed.
 * @param services empty: every service of the project.
 * @returns the failures, or null when the containers could not be listed.
 */
export async function checkStarted(
  services: readonly string[],
  listContainers: () => Promise<ContainerRow[]>,
  timing: StartCheckTiming = DEFAULT_START_CHECK_TIMING,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<StartFailure[] | null> {
  for (let elapsed = 0; ; elapsed += timing.pollMs) {
    const rows = await listContainers();
    if (rows.length === 0) return null;
    const names = (services.length > 0 ? [...new Set(services)] : [...new Set(rows.map((r) => r.Service ?? ''))])
      .filter((name) => name && name !== NOT_A_SERVICE);
    const problems = names.flatMap((service) => {
      const problem = problemOf(rows.find((r) => r.Service === service));
      return problem ? [{ service, ...problem }] : [];
    });
    const waiting = problems.some((p) => !p.final);
    if ((elapsed >= timing.observeMs && !waiting) || elapsed >= timing.deadlineMs) {
      return problems.map(({ service, reason }) => ({ service, reason }));
    }
    await sleep(timing.pollMs);
  }
}
