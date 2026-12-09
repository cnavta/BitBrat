import { Bit } from '../base-server';

describe('BaseServer.loadArchitectureYaml', () => {
  // Sprint 74 (BL-013): these tests only read architecture.yaml. Until Sprint 74 this suite read
  // the file in beforeAll and wrote it back in afterAll "in case": a truncate-and-write of the
  // repository's canonical configuration during every test run, while other suites read it in
  // parallel, and a silent revert of any edit made during the run. Do not write the real file
  // from a test; use a temporary directory.

  it('should load the real architecture.yaml from the project root', () => {
    const arch = Bit.loadArchitectureYaml();
    expect(arch).toBeDefined();
    expect(arch).not.toBeNull();
    expect(arch.name).toBe('BitBrat Platform');
  });

  it('should find platform orchestration configuration', () => {
    const arch = Bit.loadArchitectureYaml();
    const orchestration = arch?.platform?.orchestration;
    expect(orchestration).toBeDefined();
    expect(orchestration?.config?.model).toBe('event-driven');
    expect(orchestration?.stages).toBeDefined();
    expect(orchestration?.stages?.length).toBeGreaterThan(0);
  });
});
