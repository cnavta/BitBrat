/**
 * Sprint 74 (BL-003): a Bit stops its HTTP server in close() and exits after a signal.
 *
 * Before this sprint the signal handler awaited close() and returned, and the listener created by
 * start() was never closed, so every `docker stop` ended in SIGKILL (exit 137) after the grace period.
 *
 * Covers: listener closed and port released by close(); idle and stuck connections; exit code 0 after
 * a complete close(); exit code 1 on the deadline and on a close() error; repeated signals; no exit
 * under Jest; and one real child process that receives SIGTERM.
 */

import http from 'http';
import net from 'net';
import path from 'path';
import { spawn, type ChildProcess } from 'child_process';
import { Bit } from '../base-server';
import { BIT_SHUTDOWN_TIMEOUT_MS, HTTP_CLOSE_GRACE_MS, readNumericSetting } from '../tool-lifecycle-config';

/** A Bit whose exit is observable instead of real. */
class ObservedBit extends Bit {
  readonly exits: number[] = [];
  closeCalls = 0;
  closeImpl?: (reason: string) => Promise<void>;

  protected exitProcess(code: number): void {
    this.exits.push(code);
  }
  public async close(reason: string = 'manual'): Promise<void> {
    this.closeCalls++;
    if (this.closeImpl) return this.closeImpl(reason);
    return super.close(reason);
  }
  signal(reason: string): Promise<void> {
    return this.shutdownAndExit(reason);
  }
  port(): number {
    return ((this as any).bitHttpServer.address() as net.AddressInfo).port;
  }
  listening(): boolean {
    return !!(this as any).bitHttpServer?.listening;
  }
}

const canConnect = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1');
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
  });

describe('Bit shutdown (Sprint 74 BL-003)', () => {
  const savedEnv = { ...process.env };
  const bits: ObservedBit[] = [];
  const logs: Array<{ level: string; msg: string; ctx: any }> = [];

  function makeBit(): ObservedBit {
    const bit = new ObservedBit({ serviceName: 'shutdown-test' });
    const logger = bit.getLogger() as any;
    for (const level of ['info', 'warn', 'error']) {
      const original = logger[level].bind(logger);
      logger[level] = (msg: string, ctx?: any) => { logs.push({ level, msg, ctx }); return original(msg, ctx); };
    }
    bits.push(bit);
    return bit;
  }
  const logged = (msg: string) => logs.filter((l) => l.msg === msg);

  beforeEach(() => { logs.length = 0; });

  afterEach(async () => {
    for (const b of bits.splice(0)) {
      b.closeImpl = undefined;
      try { await Bit.prototype.close.call(b, 'test-cleanup'); } catch { /* ignore */ }
    }
    process.env = { ...savedEnv };
  });

  describe('close() and the HTTP server', () => {
    it('closes the listener and releases the port', async () => {
      const bit = makeBit();
      await bit.start(0, '127.0.0.1');
      const port = bit.port();
      expect(await canConnect(port)).toBe(true);

      await bit.close('test');

      expect(await canConnect(port)).toBe(false);
      expect(logged('base_server.http.closed')[0].ctx).toEqual({ graceful: true });
    });

    it('stays idempotent: a second close() does nothing', async () => {
      const bit = makeBit();
      await bit.start(0, '127.0.0.1');
      await bit.close('first');
      await bit.close('second');
      expect(logged('base_server.shutdown.start')).toHaveLength(1);
      expect(logged('base_server.http.closed')).toHaveLength(1);
    });

    it('does not wait for an idle keep-alive connection', async () => {
      const bit = makeBit();
      await bit.start(0, '127.0.0.1');
      const agent = new http.Agent({ keepAlive: true });
      await new Promise<void>((resolve, reject) => {
        http.get({ host: '127.0.0.1', port: bit.port(), path: '/healthz', agent }, (res) => {
          res.resume();
          res.on('end', () => resolve());
        }).on('error', reject);
      });

      const startedAt = Date.now();
      await bit.close('test');
      agent.destroy();

      expect(Date.now() - startedAt).toBeLessThan(HTTP_CLOSE_GRACE_MS);
      expect(logged('base_server.http.closed')[0].ctx).toEqual({ graceful: true });
    });

    it('destroys a connection that is still open after the grace period', async () => {
      const bit = makeBit();
      bit.getApp().get('/stuck', () => { /* never answers */ });
      await bit.start(0, '127.0.0.1');
      const port = bit.port();
      const clientClosed = new Promise<void>((resolve) => {
        const req = http.get({ host: '127.0.0.1', port, path: '/stuck' });
        req.on('error', () => resolve());
        req.on('close', () => resolve());
      });
      await new Promise((r) => setTimeout(r, 50));

      await bit.close('test');
      await clientClosed;

      expect(logged('base_server.http.closed')[0].ctx).toEqual({ graceful: false });
      expect(await canConnect(port)).toBe(false);
    });

    it('tolerates a Bit that never started and a stubbed listener', async () => {
      const never = makeBit();
      await expect(never.close('test')).resolves.toBeUndefined();

      const stubbed = makeBit();
      (stubbed as any).app.listen = (_p: number, _h: string, cb: () => void) => { cb(); return { close() {} }; };
      await stubbed.start(3199);
      await expect(stubbed.close('test')).resolves.toBeUndefined();
      expect(logged('base_server.http.closed')).toHaveLength(0);
    });
  });

  describe('signal shutdown', () => {
    it('runs close() and then exits with code 0', async () => {
      const bit = makeBit();
      await bit.start(0, '127.0.0.1');

      await bit.signal('signal:SIGTERM');

      expect(bit.closeCalls).toBe(1);
      expect(bit.listening()).toBe(false);
      expect(bit.exits).toEqual([0]);
      expect(logged('base_server.shutdown.start')[0].ctx).toEqual({ reason: 'signal:SIGTERM' });
      expect(logged('base_server.shutdown.complete')[0].ctx).toMatchObject({ reason: 'signal:SIGTERM', code: 0 });
    });

    it('exits only after close() has finished', async () => {
      const bit = makeBit();
      let release!: () => void;
      bit.closeImpl = () => new Promise<void>((resolve) => { release = resolve; });

      const done = bit.signal('signal:SIGTERM');
      await new Promise((r) => setTimeout(r, 30));
      expect(bit.exits).toEqual([]);

      release();
      await done;
      expect(bit.exits).toEqual([0]);
    });

    it('exits with code 1 when close() is still running at the deadline', async () => {
      process.env.BIT_SHUTDOWN_TIMEOUT_MS = '100';
      const bit = makeBit();
      let release!: () => void;
      bit.closeImpl = () => new Promise<void>((resolve) => { release = resolve; });

      const done = bit.signal('signal:SIGTERM');
      await new Promise((r) => setTimeout(r, 250));

      expect(bit.exits).toEqual([1]);
      expect(logged('base_server.shutdown.timeout')[0]).toMatchObject({
        level: 'error',
        ctx: { reason: 'signal:SIGTERM', timeoutMs: 100 },
      });

      // A close() that finishes after the deadline must not exit a second time.
      release();
      await done;
      expect(bit.exits).toEqual([1]);
      expect(logged('base_server.shutdown.complete')).toHaveLength(0);
    });

    it('exits with code 1 when close() throws', async () => {
      const bit = makeBit();
      bit.closeImpl = async () => { throw new Error('teardown failed'); };

      await bit.signal('signal:SIGINT');

      expect(bit.exits).toEqual([1]);
      expect(logged('base_server.shutdown.error')[0].ctx).toEqual({ reason: 'signal:SIGINT', error: 'teardown failed' });
    });

    it('ignores a second signal: one close(), one exit, no early exit', async () => {
      const bit = makeBit();
      let release!: () => void;
      bit.closeImpl = () => new Promise<void>((resolve) => { release = resolve; });

      const first = bit.signal('signal:SIGTERM');
      const second = bit.signal('signal:SIGINT');
      await new Promise((r) => setTimeout(r, 30));
      expect(bit.exits).toEqual([]);
      expect(logged('base_server.shutdown.signal_ignored')[0].ctx).toEqual({ reason: 'signal:SIGINT' });

      release();
      await Promise.all([first, second]);
      expect(bit.closeCalls).toBe(1);
      expect(bit.exits).toEqual([0]);
    });

    it('registers SIGTERM and SIGINT handlers that start the signal shutdown', async () => {
      const before = { term: process.listeners('SIGTERM').length, int: process.listeners('SIGINT').length };
      const bit = makeBit();
      const termHandlers = process.listeners('SIGTERM');
      expect(termHandlers.length).toBe(before.term + 1);
      expect(process.listeners('SIGINT').length).toBe(before.int + 1);

      // Call this Bit's own handler instead of emitting the signal, which would reach every Bit
      // (and Jest) in the process.
      (termHandlers[termHandlers.length - 1] as (s: NodeJS.Signals) => void)('SIGTERM');
      await (bit as any).signalShutdown;

      expect(bit.exits).toEqual([0]);
      expect(logged('base_server.shutdown.start')[0].ctx).toEqual({ reason: 'signal:SIGTERM' });
    });

    it('never exits the process under Jest with the default exit', async () => {
      const exitSpy = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
      try {
        const bit = new Bit({ serviceName: 'shutdown-default-exit' });
        await (bit as any).shutdownAndExit('signal:SIGTERM');
        expect(exitSpy).not.toHaveBeenCalled();
      } finally {
        exitSpy.mockRestore();
      }
    });

    it('leaves close() itself without an exit (bit.shutdown and embedding code)', async () => {
      const bit = makeBit();
      await bit.start(0, '127.0.0.1');
      await bit.close('bit.shutdown');
      expect(bit.exits).toEqual([]);
    });
  });

  describe('BIT_SHUTDOWN_TIMEOUT_MS', () => {
    it('defaults to 8 s, below the 10 s Docker stop grace period', () => {
      expect(readNumericSetting(BIT_SHUTDOWN_TIMEOUT_MS, {})).toBe(8000);
      expect(BIT_SHUTDOWN_TIMEOUT_MS.defaultValue).toBeLessThan(10_000);
      expect(HTTP_CLOSE_GRACE_MS).toBeLessThan(BIT_SHUTDOWN_TIMEOUT_MS.defaultValue);
    });

    it.each(['0', '-5', 'soon', '12.5'])('falls back to the default with a warn for %p', (value) => {
      const warn = jest.fn();
      expect(readNumericSetting(BIT_SHUTDOWN_TIMEOUT_MS, { BIT_SHUTDOWN_TIMEOUT_MS: value }, { warn })).toBe(8000);
      expect(warn).toHaveBeenCalledWith('config.numeric_setting.invalid', expect.objectContaining({ setting: 'BIT_SHUTDOWN_TIMEOUT_MS' }));
    });

    it('accepts a positive integer', () => {
      expect(readNumericSetting(BIT_SHUTDOWN_TIMEOUT_MS, { BIT_SHUTDOWN_TIMEOUT_MS: '2500' })).toBe(2500);
    });
  });

  describe('real process', () => {
    const fixture = path.join(__dirname, '..', '__fixtures__', 'shutdown-bit-child.ts');
    const children: ChildProcess[] = [];

    // A child that did not exit (a failing run of these tests) must not outlive the test or keep
    // Jest from finishing.
    afterEach(() => {
      for (const child of children.splice(0)) {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }
    });

    /** Starts the fixture outside Jest's environment, so the real process.exit runs. */
    function runChild(args: string[], env: Record<string, string>) {
      const childEnv: Record<string, string | undefined> = {
        ...process.env,
        NODE_ENV: 'test', // no persistence, no message bus I/O
        MESSAGE_BUS_DISABLE_IO: '1',
        ...env,
      };
      delete childEnv.JEST_WORKER_ID;
      const child = spawn(process.execPath, ['-r', 'ts-node/register/transpile-only', fixture, ...args], {
        env: childEnv as NodeJS.ProcessEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      children.push(child);
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { err += d; });
      const listening = new Promise<number>((resolve, reject) => {
        const check = () => {
          const m = out.match(/LISTENING (\d+)/);
          if (m) resolve(Number(m[1]));
        };
        child.stdout.on('data', check);
        child.once('exit', (code) => reject(new Error(`child exited early with ${code}: ${err.slice(-500)}`)));
      });
      // Bounded: if the child never exits (the pre-sprint behaviour), the test fails on its
      // assertion after 8 s instead of hanging until Jest's timeout.
      const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null } | 'still-running'>((resolve) => {
        const giveUp = setTimeout(() => resolve('still-running'), 8000);
        child.once('exit', (code, signal) => { clearTimeout(giveUp); resolve({ code, signal }); });
      });
      return { child, listening, exited, output: () => out + err };
    }

    it('exits with code 0 shortly after SIGTERM and releases its port', async () => {
      const run = runChild([], {});
      const port = await run.listening;
      expect(await canConnect(port)).toBe(true);

      const sentAt = Date.now();
      run.child.kill('SIGTERM');
      const result = await run.exited;

      expect(result).toEqual({ code: 0, signal: null });
      expect(Date.now() - sentAt).toBeLessThan(5000);
      expect(await canConnect(port)).toBe(false);
      expect(run.output()).toContain('base_server.shutdown.complete');
    }, 60_000);

    it('exits with code 1 at the deadline when close() hangs', async () => {
      const run = runChild(['hang'], { BIT_SHUTDOWN_TIMEOUT_MS: '300' });
      await run.listening;

      const sentAt = Date.now();
      run.child.kill('SIGTERM');
      const result = await run.exited;

      expect(result).toEqual({ code: 1, signal: null });
      expect(Date.now() - sentAt).toBeLessThan(5000);
      expect(run.output()).toContain('base_server.shutdown.timeout');
    }, 60_000);
  });
});
