/** Sprint 384 (BL-006): scaffolding a context must not replace the repository's .env.brat, which another context may be using. */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { scaffoldEnvironment } from './create';

describe('scaffoldEnvironment and .env.brat', () => {
  let repoRoot: string;

  beforeEach(() => {
    repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'brat-env-brat-'));
    fs.copyFileSync(path.join(process.cwd(), 'architecture.yaml'), path.join(repoRoot, 'architecture.yaml'));
    fs.mkdirSync(path.join(repoRoot, 'infrastructure/docker-compose'), { recursive: true });
    for (const m of ['log', 'warn'] as const) jest.spyOn(console, m).mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(repoRoot, { recursive: true, force: true });
  });

  const scaffold = () => scaffoldEnvironment(repoRoot, 'agent-dev-x', {
    deployment: { type: 'docker-compose', docker: { host: 'unix:///var/run/docker.sock' } },
    runtime: { persistence: { driver: 'postgres', autoDiscover: true }, gateway: { fallbackPort: 3004 } },
  });

  it('leaves an existing file as it is, and writes the context values to the directory of the context', async () => {
    const root = path.join(repoRoot, '.env.brat');
    fs.writeFileSync(root, 'BITBRAT_CONTEXT=local\nSECRET=1\n');
    await scaffold();
    expect(fs.readFileSync(root, 'utf8')).toBe('BITBRAT_CONTEXT=local\nSECRET=1\n');
    expect(fs.readFileSync(path.join(repoRoot, 'env/agent-dev-x/.env.brat'), 'utf8')).toContain('BITBRAT_CONTEXT=agent-dev-x');
  });

  it('creates no root file', async () => {
    await scaffold();
    expect(fs.existsSync(path.join(repoRoot, '.env.brat'))).toBe(false);
  });
});
