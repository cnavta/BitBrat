/**
 * Sprint 70 (BL-003): Bit lifecycle event publishing from the Bit base class.
 *
 * Covers: flag gating, payload contract, ordering relative to MCP registration and shutdown hooks,
 * idempotency, endpoint parity with internal.mcp.registration.v1, fail-open behavior, and the
 * publish timeout that keeps close() from hanging.
 */

import { Bit } from '../base-server';
import { features, FF_BIT_LIFECYCLE_EVENTS } from '../feature-flags';
import {
  INTERNAL_BIT_STARTED_V1,
  INTERNAL_BIT_STOPPED_V1,
  INTERNAL_MCP_REGISTRATION_V1,
  isBitLifecycleEventV1,
} from '../../types/events';

type Published = { subject: string; payload: any; attrs: any };

describe('Bit lifecycle events (BL-003)', () => {
  const messageBus = require('../../services/message-bus');
  const originalCreatePublisher = messageBus.createMessagePublisher;
  const savedEnv = { ...process.env };
  let published: Published[];
  let publishImpl: (subject: string, payload: any, attrs: any) => Promise<void>;
  const bits: Bit[] = [];

  beforeEach(() => {
    published = [];
    publishImpl = async (subject, payload, attrs) => { published.push({ subject, payload, attrs }); };
    messageBus.createMessagePublisher = jest.fn((subject: string) => ({
      publishJson: (payload: any, attrs: any) => publishImpl(subject, payload, attrs),
    }));
    delete process.env.MCP_EXTERNAL_URL;
    delete process.env.BIT_LIFECYCLE_PUBLISH_TIMEOUT_MS;
    features.reset();
  });

  afterEach(async () => {
    for (const b of bits.splice(0)) {
      try { await b.close('test-cleanup'); } catch { /* ignore */ }
    }
    messageBus.createMessagePublisher = originalCreatePublisher;
    features.reset();
    process.env = { ...savedEnv };
  });

  function makeBit(serviceName: string, withMcp = true): Bit {
    const bit = new Bit({ serviceName, ...(withMcp && { mcpExposure: 'platform-only' as const }) });
    // Avoid binding real sockets: Bit.close() does not close the HTTP server.
    (bit as any).app.listen = (_port: number, _host: string, cb: () => void) => { cb(); return { close() {} }; };
    bits.push(bit);
    return bit;
  }

  const lifecycle = () => published.filter((p) => p.attrs?.type !== INTERNAL_MCP_REGISTRATION_V1);
  const registration = () => published.find((p) => p.attrs?.type === INTERNAL_MCP_REGISTRATION_V1);

  describe('flag off (default)', () => {
    it('publishes no lifecycle events on start/close; registration unchanged', async () => {
      const bit = makeBit('lifecycle-test-off');
      await bit.start(3101);
      await bit.close('signal:SIGTERM');
      expect(lifecycle()).toHaveLength(0);
      expect(registration()).toBeDefined();
    });
  });

  describe('flag on', () => {
    beforeEach(() => features.setOverride(FF_BIT_LIFECYCLE_EVENTS, 'true'));

    it('publishes exactly one started event after the MCP registration, with a valid payload', async () => {
      const bit = makeBit('lifecycle-test-svc');
      await bit.start(3102);

      const types = published.map((p) => p.attrs?.type);
      expect(types).toEqual([INTERNAL_MCP_REGISTRATION_V1, INTERNAL_BIT_STARTED_V1]);

      const started = lifecycle()[0];
      expect(started.subject).toBe(`${(bit as any).config.busPrefix || ''}${INTERNAL_BIT_STARTED_V1}`);
      expect(started.attrs).toEqual({ source: 'lifecycle-test-svc', type: INTERNAL_BIT_STARTED_V1 });

      const e = started.payload;
      expect(isBitLifecycleEventV1(e)).toBe(true);
      expect(e).toMatchObject({
        v: '1',
        eventType: 'started',
        bitName: 'lifecycle-test-svc',
        bitCategory: 'platform',
        bitProfile: 'core',
        mcpExposure: 'platform-only',
        host: 'lifecycle-test-svc.bitbrat.local',
        port: 3102,
        healthEndpoint: 'http://lifecycle-test-svc:3102/healthz',
      });
      expect(e.instanceId).toMatch(/^[0-9a-f-]{36}$/);
      expect(e.correlationId).toBe(`bit-lifecycle-test-svc-${e.instanceId}-started`);
      expect(e.mcpCapabilities.tools).toBeGreaterThan(0); // bit.* control plane
      expect(e.mcpCapabilities).toEqual(expect.objectContaining({ resources: expect.any(Number), prompts: expect.any(Number) }));
    });

    it('mcpEndpoint is byte-identical to the registration url (default and MCP_EXTERNAL_URL)', async () => {
      const a = makeBit('lifecycle-test-url');
      await a.start(3103);
      expect(lifecycle()[0].payload.mcpEndpoint).toBe(registration()!.payload.payload.url);
      expect(lifecycle()[0].payload.mcpEndpoint).toBe('http://lifecycle-test-url.bitbrat.local:3103/mcp');

      published.length = 0;
      process.env.MCP_EXTERNAL_URL = 'http://external.example:9999/mcp';
      const b = makeBit('lifecycle-test-url2');
      await b.start(3104);
      expect(lifecycle()[0].payload.mcpEndpoint).toBe('http://external.example:9999/mcp');
      expect(registration()!.payload.payload.url).toBe('http://external.example:9999/mcp');
    });

    it('advertises mcpAuth=bearer (never the token) exactly when registration sends an Authorization reference', async () => {
      process.env.MCP_AUTH_TOKEN = 'super-secret-token-value';
      const a = makeBit('lifecycle-test-auth');
      await a.start(3111);
      const e = lifecycle()[0].payload;
      expect(e.mcpAuth).toBe('bearer');
      expect(registration()!.payload.payload.env).toEqual({ Authorization: 'Bearer ${MCP_AUTH_TOKEN}' });
      expect(JSON.stringify(published)).not.toContain('super-secret-token-value');

      published.length = 0;
      delete process.env.MCP_AUTH_TOKEN;
      const b = makeBit('lifecycle-test-noauth');
      await b.start(3112);
      expect(lifecycle()[0].payload).not.toHaveProperty('mcpAuth');
      expect(registration()!.payload.payload.env).toEqual({});
    });

    it('MCP-disabled Bit publishes started with mcpExposure none, no endpoint, no capabilities', async () => {
      const bit = makeBit('lifecycle-test-no-mcp', false);
      await bit.start(3105);
      expect(registration()).toBeUndefined();
      const e = lifecycle()[0].payload;
      expect(e.mcpExposure).toBe('none');
      expect(e).not.toHaveProperty('mcpEndpoint');
      expect(e).not.toHaveProperty('mcpCapabilities');
      expect(isBitLifecycleEventV1(e)).toBe(true);
    });

    it('close() publishes stopped once, first, before shutdown hooks; same instanceId as started', async () => {
      const bit = makeBit('lifecycle-test-stop');
      const order: string[] = [];
      publishImpl = async (subject, payload, attrs) => {
        published.push({ subject, payload, attrs });
        order.push(`publish:${attrs?.type}`);
      };
      bit.onShutdown(() => { order.push('shutdown-hook'); });

      await bit.start(3106);
      await bit.close('signal:SIGTERM');
      await bit.close('signal:SIGTERM'); // idempotent

      const events = lifecycle().map((p) => p.payload);
      expect(events.map((e) => e.eventType)).toEqual(['started', 'stopped']);
      expect(order.indexOf(`publish:${INTERNAL_BIT_STOPPED_V1}`)).toBeLessThan(order.indexOf('shutdown-hook'));

      const [started, stopped] = events;
      expect(stopped.instanceId).toBe(started.instanceId);
      expect(stopped.correlationId).toBe(`bit-lifecycle-test-stop-${started.instanceId}-stopped`);
      expect(stopped.metadata).toEqual({ reason: 'signal:SIGTERM', graceful: true, uptime: expect.any(Number) });
      expect(isBitLifecycleEventV1(stopped)).toBe(true);
    });

    it('marks error-driven shutdowns as not graceful', async () => {
      const bit = makeBit('lifecycle-test-err');
      await bit.start(3107);
      await bit.close('uncaught-exception');
      expect(lifecycle()[1].payload.metadata.graceful).toBe(false);
    });

    it('does not publish stopped when started was never published', async () => {
      const bit = makeBit('lifecycle-test-never-started');
      await bit.close('process-exit');
      expect(lifecycle()).toHaveLength(0);
    });

    it('distinct processes (instances) get distinct instanceIds', async () => {
      const a = makeBit('lifecycle-test-a');
      const b = makeBit('lifecycle-test-a');
      await a.start(3108);
      await b.start(3108);
      const [ea, eb] = lifecycle().map((p) => p.payload);
      expect(ea.bitName).toBe(eb.bitName);
      expect(ea.instanceId).not.toBe(eb.instanceId);
    });

    it('fail-open: a throwing publisher does not break start() or close()', async () => {
      publishImpl = async (_s, _p, attrs) => {
        if (attrs?.type !== INTERNAL_MCP_REGISTRATION_V1) throw new Error('bus down');
      };
      const bit = makeBit('lifecycle-test-throw');
      const warn = jest.spyOn((bit as any).getLogger(), 'warn');
      await expect(bit.start(3109)).resolves.toBeUndefined();
      await expect(bit.close('signal:SIGTERM')).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledWith('bit_lifecycle.event_publish_failed', expect.objectContaining({ eventType: 'started' }));
    });

    it('start() overrides that own their listener announce via publishLifecycleStarted (api-gateway pattern)', async () => {
      // Found in staging E2E (BL-010): api-gateway overrides start() and never calls super.start().
      class OwnListenerBit extends Bit {
        async start(port: number): Promise<void> {
          this.getApp().locals.port = port;
          await this.publishRegistration();
          await this.publishLifecycleStarted();
          await this.publishLifecycleStarted(); // idempotent
        }
      }
      const bit = new OwnListenerBit({ serviceName: 'lifecycle-test-own-listener', mcpExposure: 'platform-only' });
      bits.push(bit);
      await bit.start(3112);
      expect(published.map((p) => p.attrs?.type)).toEqual([INTERNAL_MCP_REGISTRATION_V1, INTERNAL_BIT_STARTED_V1]);
      await bit.close('signal:SIGTERM');
      expect(lifecycle().map((p) => p.payload.eventType)).toEqual(['started', 'stopped']);
    });

    it('a stalled publish times out so close() cannot hang', async () => {
      const bit = makeBit('lifecycle-test-stall');
      await bit.start(3110);
      process.env.BIT_LIFECYCLE_PUBLISH_TIMEOUT_MS = '50';
      publishImpl = () => new Promise(() => { /* never resolves */ });
      const warn = jest.spyOn((bit as any).getLogger(), 'warn');
      const t0 = Date.now();
      await bit.close('signal:SIGTERM');
      expect(Date.now() - t0).toBeLessThan(2000);
      expect(warn).toHaveBeenCalledWith(
        'bit_lifecycle.event_publish_failed',
        expect.objectContaining({ eventType: 'stopped', error: expect.stringMatching(/timed out/) })
      );
    });
  });
});

describe('Bit start() overrides announce lifecycle (source guard)', () => {
  /** Body of the first `start(` method in a class source, found by brace matching. */
  function startBody(src: string): string | null {
    const m = /^\s+(?:public\s+|protected\s+)?(?:override\s+)?async\s+start\s*\(/m.exec(src);
    if (!m) return null;
    let depth = 0;
    let seen = false;
    for (let i = src.indexOf('{', m.index + m[0].length); i < src.length; i++) {
      if (src[i] === '{') { depth++; seen = true; }
      else if (src[i] === '}') { depth--; if (seen && depth === 0) return src.slice(m.index, i + 1); }
    }
    return null;
  }

  it('every Bit in src/apps that overrides start() calls super.start() or publishLifecycleStarted()', () => {
    const fs = require('fs');
    const path = require('path');
    const appsDir = path.join(__dirname, '..', '..', 'apps');
    const offenders: string[] = [];
    let overrides = 0;
    for (const file of fs.readdirSync(appsDir)) {
      if (!file.endsWith('.ts') || file.endsWith('.test.ts')) continue;
      const src: string = fs.readFileSync(path.join(appsDir, file), 'utf8');
      if (!/extends\s+(Bit|BaseServer)\b/.test(src)) continue;
      const body = startBody(src);
      if (!body) continue;
      overrides++;
      if (!/super\.start\(|this\.publishLifecycleStarted\(/.test(body)) offenders.push(file);
    }
    expect(overrides).toBeGreaterThan(0);
    expect(offenders).toEqual([]);
  });
});
