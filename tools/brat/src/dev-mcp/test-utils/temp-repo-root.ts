/**
 * Sprint 74 (BL-013): a temporary directory that stands in for the repository root in tests that
 * provision agent-dev contexts.
 *
 * Provisioning writes into the root it is given: `.brat/ephemeral-contexts.yaml`,
 * `env/<context>/`, `infrastructure/docker-compose/docker-compose.<context>.yaml` and `.env.brat`.
 * Tests that used the working repository left those behind (or, worse, removed a developer's own
 * agent-dev contexts when they cleaned up). A test must never be given the real root.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** The repository this test file belongs to (read-only use: the files below are copied from it). */
export const REAL_REPO_ROOT = path.resolve(__dirname, '../../../../..');

export interface TempRepoRoot {
  /** Absolute path of the temporary root. */
  root: string;
  /** Removes the temporary root. Safe to call more than once. */
  cleanup: () => void;
}

/**
 * Creates the temporary root with what provisioning and destroying need from a checkout:
 * - `architecture.yaml` (service list and contexts);
 * - `infrastructure/docker-compose/` (the generated compose file is written there) with
 *   `docker-compose.local.yaml`, which DockerOrchestrator requires as the fallback when a
 *   context's own compose file is gone (a second destroy of the same context).
 * Everything provisioning writes lands under the temporary root.
 */
export function createTempRepoRoot(): TempRepoRoot {
  // realpath: on macOS os.tmpdir() is a symlink, and paths are compared as strings in assertions.
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'brat-agent-dev-test-')));
  fs.copyFileSync(path.join(REAL_REPO_ROOT, 'architecture.yaml'), path.join(root, 'architecture.yaml'));
  const composeDir = path.join('infrastructure', 'docker-compose');
  fs.mkdirSync(path.join(root, composeDir, 'services'), { recursive: true });
  fs.copyFileSync(
    path.join(REAL_REPO_ROOT, composeDir, 'docker-compose.local.yaml'),
    path.join(root, composeDir, 'docker-compose.local.yaml'),
  );
  return {
    root,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}
