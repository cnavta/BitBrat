import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';
import {
  FeatureGate,
  FF_TOOL_HEARTBEAT_MONITOR,
  FF_TOOL_STATUS_ENFORCEMENT,
  FF_TOOL_LIFECYCLE_EVENTS,
  FF_TOOL_EXECUTION_METRICS,
} from '../feature-flags';
import {
  BIT_HEARTBEAT_INTERVAL_MS,
  BIT_HEARTBEAT_TIMEOUT_MS,
  HEARTBEAT_CHECK_INTERVAL_MS,
  TOOL_METRICS_AGGREGATE_INTERVAL_MS,
  TOOL_METRICS_RETENTION_DAYS,
  SPRINT_71_NUMERIC_SETTINGS,
  readNumericSetting,
  effectiveHeartbeatTimeoutMs,
  heartbeatMessageTtlSeconds,
} from '../tool-lifecycle-config';
import { Bit } from '../base-server';

const FLAGS: Array<[string, string]> = [
  [FF_TOOL_HEARTBEAT_MONITOR, 'ENABLE_TOOL_HEARTBEAT_MONITOR'],
  [FF_TOOL_STATUS_ENFORCEMENT, 'ENABLE_TOOL_STATUS_ENFORCEMENT'],
  [FF_TOOL_LIFECYCLE_EVENTS, 'ENABLE_TOOL_LIFECYCLE_EVENTS'],
  [FF_TOOL_EXECUTION_METRICS, 'ENABLE_TOOL_EXECUTION_METRICS'],
];

describe('Sprint 71 feature flags (BL-003)', () => {
  it('uses the approved canonical keys', () => {
    expect(FLAGS.map(([k]) => k)).toEqual([
      'tool.heartbeat.monitor.enabled',
      'tool.status.enforcement.enabled',
      'tool.lifecycle.events.enabled',
      'tool.execution.metrics.enabled',
    ]);
  });

  it('registers all four keys in the manifest', () => {
    expect(new FeatureGate({}).keys()).toEqual(expect.arrayContaining(FLAGS.map(([k]) => k)));
  });

  it.each(FLAGS)('%s defaults to false and follows %s', (key, envName) => {
    expect(new FeatureGate({}).enabled(key)).toBe(false);
    expect(new FeatureGate({ [envName]: 'true' }).enabled(key)).toBe(true);
    expect(new FeatureGate({ [envName]: 'false' }).enabled(key)).toBe(false);
    expect(new FeatureGate({ [envName]: 'garbage' }).enabled(key)).toBe(false);
  });
});

describe('Sprint 71 settings are never required keys (D10 source guard)', () => {
  const archPath = path.resolve(__dirname, '../../../architecture.yaml');
  const arch = yaml.load(fs.readFileSync(archPath, 'utf8')) as any;
  const forbidden = [...FLAGS.map(([, env]) => env), ...SPRINT_71_NUMERIC_SETTINGS.map((s) => s.name)];

  /** Collects every string listed under any `env:` array anywhere in architecture.yaml. */
  function collectEnvLists(node: unknown, out: string[] = []): string[] {
    if (Array.isArray(node)) node.forEach((n) => collectEnvLists(n, out));
    else if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (k === 'env' && Array.isArray(v)) v.forEach((x) => typeof x === 'string' && out.push(x.split('=')[0].trim()));
        collectEnvLists(v, out);
      }
    }
    return out;
  }

  it('lists none of the four flags or five numeric settings under any env list', () => {
    const listed = collectEnvLists(arch);
    expect(listed.length).toBeGreaterThan(0); // sanity: the walker finds env lists
    for (const key of forbidden) expect(listed).not.toContain(key);
  });

  it('computes none of them as required for any service', () => {
    const services = Object.keys(arch.services || {});
    expect(services).toContain('tool-orchestrator');
    for (const svc of services) {
      const required = Bit.computeRequiredKeysFromArchitecture(svc);
      for (const key of forbidden) expect(required).not.toContain(key);
    }
  });
});

describe('Sprint 71 numeric settings (BL-003)', () => {
  it('uses the approved defaults', () => {
    expect(readNumericSetting(BIT_HEARTBEAT_INTERVAL_MS, {})).toBe(30000);
    expect(readNumericSetting(BIT_HEARTBEAT_TIMEOUT_MS, {})).toBe(90000);
    expect(readNumericSetting(HEARTBEAT_CHECK_INTERVAL_MS, {})).toBe(60000);
    expect(readNumericSetting(TOOL_METRICS_AGGREGATE_INTERVAL_MS, {})).toBe(60000);
    expect(readNumericSetting(TOOL_METRICS_RETENTION_DAYS, {})).toBe(30);
  });

  it('accepts valid overrides without logging', () => {
    const warn = jest.fn();
    expect(readNumericSetting(BIT_HEARTBEAT_INTERVAL_MS, { BIT_HEARTBEAT_INTERVAL_MS: '60000' }, { warn })).toBe(60000);
    expect(readNumericSetting(TOOL_METRICS_RETENTION_DAYS, { TOOL_METRICS_RETENTION_DAYS: ' 7 ' }, { warn })).toBe(7);
    expect(readNumericSetting(BIT_HEARTBEAT_TIMEOUT_MS, { BIT_HEARTBEAT_TIMEOUT_MS: '' }, { warn })).toBe(90000);
    expect(warn).not.toHaveBeenCalled();
  });

  it('accepts 0 only where it means disabled (heartbeat interval)', () => {
    const warn = jest.fn();
    expect(readNumericSetting(BIT_HEARTBEAT_INTERVAL_MS, { BIT_HEARTBEAT_INTERVAL_MS: '0' }, { warn })).toBe(0);
    expect(warn).not.toHaveBeenCalled();
    expect(readNumericSetting(HEARTBEAT_CHECK_INTERVAL_MS, { HEARTBEAT_CHECK_INTERVAL_MS: '0' }, { warn })).toBe(60000);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['negative', '-1'],
    ['non-numeric', 'thirty'],
    ['fractional', '1500.5'],
    ['below minimum', '999'],
    ['infinite', 'Infinity'],
  ])('falls back to the default with a warn log for a %s value', (_label, raw) => {
    const warn = jest.fn();
    expect(readNumericSetting(BIT_HEARTBEAT_INTERVAL_MS, { BIT_HEARTBEAT_INTERVAL_MS: raw }, { warn })).toBe(30000);
    expect(warn).toHaveBeenCalledWith('config.numeric_setting.invalid', expect.objectContaining({
      setting: 'BIT_HEARTBEAT_INTERVAL_MS', value: raw, usingDefault: 30000,
    }));
  });

  it('effective timeout is never shorter than three heartbeat intervals', () => {
    expect(effectiveHeartbeatTimeoutMs(90000, 30000)).toBe(90000);
    expect(effectiveHeartbeatTimeoutMs(90000, 60000)).toBe(180000);
    expect(effectiveHeartbeatTimeoutMs(90000, 1000)).toBe(90000);
  });

  it('BL-018: heartbeat message TTL is max(300 s, 3 x interval), in whole seconds', () => {
    expect(heartbeatMessageTtlSeconds(30000)).toBe(300);
    expect(heartbeatMessageTtlSeconds(1000)).toBe(300);
    expect(heartbeatMessageTtlSeconds(100000)).toBe(300);
    expect(heartbeatMessageTtlSeconds(200000)).toBe(600);
    expect(heartbeatMessageTtlSeconds(100333)).toBe(301);
  });
});
