import { FeatureGate, FF_BIT_LIFECYCLE_EVENTS, FF_TOOL_LIFECYCLE_DISCOVERY } from '../feature-flags';
import { Bit } from '../base-server';

describe('Sprint 70 lifecycle feature flags (BL-002)', () => {
  it('uses the approved canonical keys', () => {
    expect(FF_BIT_LIFECYCLE_EVENTS).toBe('bit.lifecycle.events.enabled');
    expect(FF_TOOL_LIFECYCLE_DISCOVERY).toBe('tool.lifecycle.discovery.enabled');
  });

  it('registers both keys in the manifest', () => {
    const keys = new FeatureGate({}).keys();
    expect(keys).toEqual(expect.arrayContaining([FF_BIT_LIFECYCLE_EVENTS, FF_TOOL_LIFECYCLE_DISCOVERY]));
  });

  it.each([
    [FF_BIT_LIFECYCLE_EVENTS, 'ENABLE_BIT_LIFECYCLE_EVENTS'],
    [FF_TOOL_LIFECYCLE_DISCOVERY, 'ENABLE_LIFECYCLE_TOOL_DISCOVERY'],
  ])('%s defaults to false and follows %s', (key, envName) => {
    expect(new FeatureGate({}).enabled(key)).toBe(false);
    expect(new FeatureGate({ [envName]: 'true' }).enabled(key)).toBe(true);
    expect(new FeatureGate({ [envName]: 'false' }).enabled(key)).toBe(false);
    expect(new FeatureGate({ [envName]: 'garbage' }).enabled(key)).toBe(false);
  });

  it('supports runtime override (bit.flags control plane)', () => {
    const gate = new FeatureGate({});
    gate.setOverride(FF_BIT_LIFECYCLE_EVENTS, 'true');
    expect(gate.enabled(FF_BIT_LIFECYCLE_EVENTS)).toBe(true);
  });

  it('flag env vars are NOT required keys in architecture.yaml (listing them would make services exit when unset)', () => {
    for (const svc of ['tool-orchestrator', 'utility', 'persistence', 'scheduler', 'query-analyzer', 'disposition-service']) {
      const required = Bit.computeRequiredKeysFromArchitecture(svc);
      expect(required).not.toContain('ENABLE_BIT_LIFECYCLE_EVENTS');
      expect(required).not.toContain('ENABLE_LIFECYCLE_TOOL_DISCOVERY');
    }
  });
});
