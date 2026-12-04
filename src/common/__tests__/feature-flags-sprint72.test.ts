import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';
import { FeatureGate, FF_EXTERNAL_MCP_IMPORT } from '../feature-flags';
import {
  MCP_IMPORT_TIMEOUT_MS,
  MCP_IMPORT_MAX_TOOLS,
  MCP_IMPORT_REQUEST_MAX_AGE_MS,
  EXTERNAL_MCP_PROBE_INTERVAL_MS,
  EXTERNAL_MCP_PROBE_FAILURES,
  EXTERNAL_MCP_ALLOWED_HOSTS,
  SPRINT_72_NUMERIC_SETTINGS,
  readNumericSetting,
  readAllowedHosts,
} from '../tool-lifecycle-config';
import { Bit } from '../base-server';

const repoRoot = path.resolve(__dirname, '../../..');

describe('Sprint 72 feature flag (BL-003, D12)', () => {
  it('uses the approved canonical key', () => {
    expect(FF_EXTERNAL_MCP_IMPORT).toBe('tool.external.import.enabled');
    expect(new FeatureGate({}).keys()).toContain(FF_EXTERNAL_MCP_IMPORT);
  });

  it('defaults to false and follows ENABLE_EXTERNAL_MCP_IMPORT', () => {
    expect(new FeatureGate({}).enabled(FF_EXTERNAL_MCP_IMPORT)).toBe(false);
    expect(new FeatureGate({ ENABLE_EXTERNAL_MCP_IMPORT: 'true' }).enabled(FF_EXTERNAL_MCP_IMPORT)).toBe(true);
    expect(new FeatureGate({ ENABLE_EXTERNAL_MCP_IMPORT: 'false' }).enabled(FF_EXTERNAL_MCP_IMPORT)).toBe(false);
    expect(new FeatureGate({ ENABLE_EXTERNAL_MCP_IMPORT: 'garbage' }).enabled(FF_EXTERNAL_MCP_IMPORT)).toBe(false);
  });

  it('declares default false in the manifest', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'src/common/feature-flags.manifest.json'), 'utf8'));
    const flags: any[] = Array.isArray(manifest) ? manifest : manifest.flags;
    const entry = flags.find((f) => f.key === FF_EXTERNAL_MCP_IMPORT);
    expect(entry).toEqual(expect.objectContaining({ env: ['ENABLE_EXTERNAL_MCP_IMPORT'], default: false }));
  });

  it('is documented as false in env/local/global.yaml', () => {
    const local = yaml.load(fs.readFileSync(path.join(repoRoot, 'env/local/global.yaml'), 'utf8')) as Record<string, unknown>;
    expect(local.ENABLE_EXTERNAL_MCP_IMPORT).toBe(false);
  });
});

describe('Sprint 72 settings are never required keys (D12 source guard)', () => {
  const arch = yaml.load(fs.readFileSync(path.join(repoRoot, 'architecture.yaml'), 'utf8')) as any;
  const forbidden = [
    'ENABLE_EXTERNAL_MCP_IMPORT',
    EXTERNAL_MCP_ALLOWED_HOSTS,
    'API_GATEWAY_DEV_AUTO_GRANT',
    ...SPRINT_72_NUMERIC_SETTINGS.map((s) => s.name),
  ];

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

  it('covers the flag, the allowlist, the gateway dev grant and the five numeric settings', () => {
    expect(forbidden).toHaveLength(8);
  });

  it('lists none of them under any env list', () => {
    const listed = collectEnvLists(arch);
    expect(listed.length).toBeGreaterThan(0); // sanity: the walker finds env lists
    for (const key of forbidden) expect(listed).not.toContain(key);
  });

  it('computes none of them as required for any service', () => {
    const services = Object.keys(arch.services || {});
    expect(services).toEqual(expect.arrayContaining(['tool-orchestrator', 'api-gateway']));
    for (const svc of services) {
      const required = Bit.computeRequiredKeysFromArchitecture(svc);
      for (const key of forbidden) expect(required).not.toContain(key);
    }
  });
});

describe('Sprint 72 numeric settings (BL-003)', () => {
  it('uses the approved defaults', () => {
    expect(readNumericSetting(MCP_IMPORT_TIMEOUT_MS, {})).toBe(30000);
    expect(readNumericSetting(MCP_IMPORT_MAX_TOOLS, {})).toBe(25);
    expect(readNumericSetting(MCP_IMPORT_REQUEST_MAX_AGE_MS, {})).toBe(300000);
    expect(readNumericSetting(EXTERNAL_MCP_PROBE_INTERVAL_MS, {})).toBe(60000);
    expect(readNumericSetting(EXTERNAL_MCP_PROBE_FAILURES, {})).toBe(3);
  });

  it('accepts valid overrides without logging', () => {
    const warn = jest.fn();
    expect(readNumericSetting(MCP_IMPORT_TIMEOUT_MS, { MCP_IMPORT_TIMEOUT_MS: '5000' }, { warn })).toBe(5000);
    expect(readNumericSetting(MCP_IMPORT_MAX_TOOLS, { MCP_IMPORT_MAX_TOOLS: '1' }, { warn })).toBe(1);
    expect(readNumericSetting(EXTERNAL_MCP_PROBE_FAILURES, { EXTERNAL_MCP_PROBE_FAILURES: ' 5 ' }, { warn })).toBe(5);
    expect(warn).not.toHaveBeenCalled();
  });

  it('accepts 0 only for the probe interval (disables the probe)', () => {
    const warn = jest.fn();
    expect(readNumericSetting(EXTERNAL_MCP_PROBE_INTERVAL_MS, { EXTERNAL_MCP_PROBE_INTERVAL_MS: '0' }, { warn })).toBe(0);
    expect(warn).not.toHaveBeenCalled();
    for (const spec of [MCP_IMPORT_TIMEOUT_MS, MCP_IMPORT_MAX_TOOLS, MCP_IMPORT_REQUEST_MAX_AGE_MS, EXTERNAL_MCP_PROBE_FAILURES]) {
      expect(readNumericSetting(spec, { [spec.name]: '0' }, { warn })).toBe(spec.defaultValue);
    }
    expect(warn).toHaveBeenCalledTimes(4);
  });

  it.each([
    ['negative', '-1'],
    ['non-numeric', 'many'],
    ['fractional', '2.5'],
    ['below minimum', '999'],
  ])('falls back to the default with a warn log for a %s value', (_label, raw) => {
    const warn = jest.fn();
    expect(readNumericSetting(MCP_IMPORT_TIMEOUT_MS, { MCP_IMPORT_TIMEOUT_MS: raw }, { warn })).toBe(30000);
    expect(warn).toHaveBeenCalledWith('config.numeric_setting.invalid', expect.objectContaining({
      setting: 'MCP_IMPORT_TIMEOUT_MS', value: raw, usingDefault: 30000,
    }));
  });
});

describe('EXTERNAL_MCP_ALLOWED_HOSTS parsing (BL-003, D3)', () => {
  it('is empty (deny all) when unset or blank', () => {
    expect(readAllowedHosts({})).toEqual([]);
    expect(readAllowedHosts({ EXTERNAL_MCP_ALLOWED_HOSTS: '' })).toEqual([]);
    expect(readAllowedHosts({ EXTERNAL_MCP_ALLOWED_HOSTS: ' , ,' })).toEqual([]);
  });

  it('parses exact hosts, *.domain and host:port into normalized entries', () => {
    const warn = jest.fn();
    expect(readAllowedHosts({ EXTERNAL_MCP_ALLOWED_HOSTS: ' MCP.Example.com , *.tools.example.org,fixture:8080, api.example.net.,[2001:db8::1]:443' }, { warn })).toEqual([
      { pattern: 'mcp.example.com', host: 'mcp.example.com', wildcard: false },
      { pattern: '*.tools.example.org', host: 'tools.example.org', wildcard: true },
      { pattern: 'fixture:8080', host: 'fixture', wildcard: false, port: 8080 },
      { pattern: 'api.example.net', host: 'api.example.net', wildcard: false },
      { pattern: '[2001:db8::1]:443', host: '[2001:db8::1]', wildcard: false, port: 443 },
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('removes duplicates after normalization', () => {
    expect(readAllowedHosts({ EXTERNAL_MCP_ALLOWED_HOSTS: 'a.example.com,A.EXAMPLE.COM,a.example.com.' })).toHaveLength(1);
  });

  it.each([
    ['a bare wildcard', '*'],
    ['a TLD wildcard', '*.com'],
    ['a URL', 'https://mcp.example.com/mcp'],
    ['a path', 'mcp.example.com/mcp'],
    ['an out-of-range port', 'mcp.example.com:70000'],
    ['port zero', 'mcp.example.com:0'],
    ['an unbracketed IPv6 literal', 'fe80::1'],
    ['a wildcard IPv6 literal', '*.[::1]'],
    ['an underscore host', 'my_host.example.com'],
    ['a mid-label wildcard', 'mcp.*.example.com'],
  ])('drops %s with a warn log and keeps valid entries', (_label, bad) => {
    const warn = jest.fn();
    expect(readAllowedHosts({ EXTERNAL_MCP_ALLOWED_HOSTS: `${bad},ok.example.com` }, { warn })).toEqual([
      { pattern: 'ok.example.com', host: 'ok.example.com', wildcard: false },
    ]);
    expect(warn).toHaveBeenCalledWith('config.allowed_hosts.invalid_entry', { setting: 'EXTERNAL_MCP_ALLOWED_HOSTS', entry: bad });
  });
});
