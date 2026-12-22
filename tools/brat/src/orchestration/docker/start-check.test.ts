import { checkStarted, parseComposePs, parseUnsetVariables, type ContainerRow } from './start-check';

const timing = { observeMs: 15_000, deadlineMs: 120_000, pollMs: 5_000 };
const up = (Service: string, Health = 'healthy'): ContainerRow => ({ Service, State: 'running', Health });

/** `at(elapsedMs)` gives the containers at that time; returns the result and how long the check took. */
async function run(services: string[], at: (elapsed: number) => ContainerRow[]) {
  let elapsed = 0;
  const failures = await checkStarted(services, async () => at(elapsed), timing, async (ms) => { elapsed += ms; });
  return { failures, elapsed };
}

describe('checkStarted (Sprint 384, BL-003)', () => {
  it('passes services that stay up, with or without a health check', async () => {
    expect(await run(['a', 'b'], () => [up('a'), up('b', '')])).toEqual({ failures: [], elapsed: 15_000 });
  });

  it('finds a container that exits some seconds after it started', async () => {
    const { failures } = await run(['a', 'b'], (t) => [up('a'), t < 10_000 ? up('b', 'starting') : { Service: 'b', State: 'exited', ExitCode: 1 }]);
    expect(failures).toEqual([{ service: 'b', reason: 'exited with code 1' }]);
  });

  it('waits for a slow health check', async () => {
    expect(await run(['a'], (t) => [up('a', t < 60_000 ? 'starting' : 'healthy')])).toEqual({ failures: [], elapsed: 60_000 });
  });

  it('fails a service that is unhealthy, or restarting, until the deadline', async () => {
    const { failures, elapsed } = await run(['a', 'b'], () => [up('a', 'unhealthy'), { Service: 'b', State: 'restarting' }]);
    expect(failures).toEqual([{ service: 'a', reason: 'health check fails' }, { service: 'b', reason: 'state is restarting' }]);
    expect(elapsed).toBe(120_000);
  });

  it('fails a service without a container', async () => {
    expect((await run(['a', 'gone'], () => [up('a')])).failures).toEqual([{ service: 'gone', reason: 'no container was created' }]);
  });

  it('ignores the base image container, which is expected to exit', async () => {
    const rows = [up('a'), { Service: 'bitbrat-base', State: 'exited', ExitCode: 0 }];
    expect((await run(['a', 'bitbrat-base'], () => rows)).failures).toEqual([]);
    expect((await run([], () => rows)).failures).toEqual([]);
  });

  it('says that it does not know when nothing can be listed', async () => {
    expect((await run(['a'], () => [])).failures).toBeNull();
  });
});

describe('compose output', () => {
  it('reads one object per line, an array, and nothing', () => {
    expect(parseComposePs('{"Service":"a"}\n{"Service":"b"}\n').map((r) => r.Service)).toEqual(['a', 'b']);
    expect(parseComposePs('[{"Service":"a"}]')).toEqual([{ Service: 'a' }]);
    expect(parseComposePs('')).toEqual([]);
    expect(parseComposePs('{broken')).toEqual([]);
  });

  it('lists each unset variable once', () => {
    const line = (v: string) => `time="2026-12-22T10:00:00Z" level=warning msg="The \\"${v}\\" variable is not set. Defaulting to a blank string."`;
    expect(parseUnsetVariables([line('B_KEY'), line('A_KEY'), line('B_KEY')].join('\n'))).toEqual(['A_KEY', 'B_KEY']);
    expect(parseUnsetVariables('WARN[0000] The "A_KEY" variable is not set. Defaulting to a blank string.')).toEqual(['A_KEY']);
    expect(parseUnsetVariables('')).toEqual([]);
  });
});
