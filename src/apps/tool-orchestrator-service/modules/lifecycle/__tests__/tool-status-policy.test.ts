/**
 * Sprint 71 (BL-004): tool status model - transitions, execution policy, serving rule, and
 * complete (shallow-merge safe) lifecycle objects.
 */
import {
  TRANSITIONS,
  canTransition,
  executionPolicy,
  isServableTool,
  lifecycleForBitStopped,
  lifecycleForReactivation,
  lifecycleForDegradation,
  lifecycleForRecovery,
  DEPRECATED_BY_BIT_STOPPED,
  DEGRADED_BY_HEARTBEAT_TIMEOUT,
} from '../tool-status-policy';
import type { ToolLifecycleInfo, ToolStatus } from '../../types';

const tool = (status: ToolStatus | undefined, lifecycle?: ToolLifecycleInfo, origin = 'utility') => ({
  id: 'mcp:get_current_time',
  status: status as ToolStatus,
  lifecycle,
  sourceMetadata: { mcpServer: { name: origin } },
});

describe('tool status transitions (D1, D5)', () => {
  it('degrades only active tools on heartbeat timeout', () => {
    expect(canTransition(tool('active'), 'degraded', 'heartbeat.timeout')).toBe(true);
    for (const s of ['degraded', 'deprecated', 'disabled'] as ToolStatus[]) {
      expect(canTransition(tool(s), 'degraded', 'heartbeat.timeout')).toBe(false);
    }
  });

  it('recovers only heartbeat-degraded tools, on heartbeat or restart', () => {
    const degraded = tool('degraded', { degradedBy: DEGRADED_BY_HEARTBEAT_TIMEOUT });
    expect(canTransition(degraded, 'active', 'bit.heartbeat')).toBe(true);
    expect(canTransition(degraded, 'active', 'bit.started')).toBe(true);
    expect(canTransition(tool('degraded'), 'active', 'bit.heartbeat')).toBe(false); // no marker: not ours
  });

  it('reactivates only Bit-stopped deprecations on restart; never on heartbeat', () => {
    const stopped = tool('deprecated', { deprecatedBy: DEPRECATED_BY_BIT_STOPPED });
    expect(canTransition(stopped, 'active', 'bit.started')).toBe(true);
    expect(canTransition(stopped, 'active', 'bit.heartbeat')).toBe(false);
    expect(canTransition(tool('deprecated', { deprecatedBy: 'cleanup.self-import' }), 'active', 'bit.started')).toBe(false);
    expect(canTransition(tool('deprecated'), 'active', 'bit.started')).toBe(false);
  });

  it('deprecates active and heartbeat-degraded tools when the Bit stops', () => {
    expect(canTransition(tool('active'), 'deprecated', 'bit.stopped')).toBe(true);
    expect(canTransition(tool('degraded', { degradedBy: DEGRADED_BY_HEARTBEAT_TIMEOUT }), 'deprecated', 'bit.stopped')).toBe(true);
  });

  it('never changes disabled tools through any lifecycle trigger', () => {
    expect(TRANSITIONS.some((t) => t.from === 'disabled' || t.to === 'disabled')).toBe(false);
    for (const to of ['active', 'degraded', 'deprecated'] as ToolStatus[]) {
      for (const trig of ['bit.stopped', 'bit.started', 'bit.heartbeat', 'heartbeat.timeout'] as const) {
        expect(canTransition(tool('disabled'), to, trig)).toBe(false);
      }
    }
  });
});

describe('executionPolicy (D6)', () => {
  it('executes active tools and legacy rows without a status', () => {
    expect(executionPolicy(tool('active'))).toEqual({ action: 'execute' });
    expect(executionPolicy(tool(undefined))).toEqual({ action: 'execute' });
  });

  it('executes degraded tools with a warning carrying the degradation reason', () => {
    const d = executionPolicy(tool('degraded', {
      degradedBy: DEGRADED_BY_HEARTBEAT_TIMEOUT,
      degradedReason: 'No heartbeat from utility for 95s (timeout 90s)',
    }));
    expect(d).toEqual({ action: 'execute-with-warning', reason: 'No heartbeat from utility for 95s (timeout 90s)' });
    expect(executionPolicy(tool('degraded'))).toMatchObject({ action: 'execute-with-warning', reason: expect.stringContaining("'utility'") });
  });

  it('fails fast with TOOL_SOURCE_STOPPED for Bit-stopped deprecations (temporary, LLM-readable)', () => {
    const d = executionPolicy(tool('deprecated', { deprecatedBy: DEPRECATED_BY_BIT_STOPPED, deprecatedReason: 'Source Bit stopped: signal:SIGTERM' }));
    expect(d).toMatchObject({ action: 'fail-fast', code: 'TOOL_SOURCE_STOPPED', reason: 'Source Bit stopped: signal:SIGTERM' });
    if (d.action !== 'fail-fast') throw new Error('expected fail-fast');
    expect(d.message).toContain("'mcp:get_current_time' is temporarily unavailable");
    expect(d.message).toContain("source service 'utility' is stopped");
    expect(d.message).toContain('use a different tool');
  });

  it.each([
    ['manual (no marker)', undefined, 'no reason recorded'],
    ['self-import cleanup', { deprecatedBy: 'cleanup.self-import' as const, deprecatedReason: 'circular self-import' }, 'circular self-import'],
  ])('fails fast with TOOL_DEPRECATED for other deprecations: %s', (_l, lifecycle, reason) => {
    const d = executionPolicy(tool('deprecated', lifecycle));
    expect(d).toMatchObject({ action: 'fail-fast', code: 'TOOL_DEPRECATED', reason });
    if (d.action !== 'fail-fast') throw new Error('expected fail-fast');
    expect(d.message).toContain('is deprecated');
  });

  it('fails fast with TOOL_DISABLED for disabled tools', () => {
    expect(executionPolicy(tool('disabled'))).toMatchObject({
      action: 'fail-fast', code: 'TOOL_DISABLED', message: expect.stringContaining('disabled by an administrator'),
    });
  });

  it('fails open (execute with warning) on an unrecognized status', () => {
    expect(executionPolicy(tool('paused' as ToolStatus))).toMatchObject({ action: 'execute-with-warning' });
  });
});

describe('isServableTool (tools/list)', () => {
  it.each([
    ['active', tool('active'), true],
    ['degraded', tool('degraded', { degradedBy: DEGRADED_BY_HEARTBEAT_TIMEOUT }), true],
    ['Bit-stopped deprecation', tool('deprecated', { deprecatedBy: DEPRECATED_BY_BIT_STOPPED }), true],
    ['manual deprecation', tool('deprecated'), false],
    ['self-import deprecation', tool('deprecated', { deprecatedBy: 'cleanup.self-import' }), false],
    ['disabled', tool('disabled'), false],
  ])('%s -> %s', (_l, t, expected) => {
    expect(isServableTool(t)).toBe(expected);
  });
});

describe('complete lifecycle objects (shallow-merge safe)', () => {
  /** Emulates the store: a merge write REPLACES the top-level `lifecycle` key with what was written. */
  const merge = (stored: Record<string, unknown>, write: Record<string, unknown>) => ({ ...stored, ...write });

  it('keeps unrelated fields across deprecate -> reactivate -> degrade -> recover', () => {
    let row: Record<string, any> = { status: 'active', lifecycle: { futureField: 'kept' } };

    row = merge(row, { status: 'deprecated', lifecycle: lifecycleForBitStopped(row.lifecycle, { at: 't1', reason: 'Source Bit stopped: SIGTERM', instanceId: 'i1' }) });
    expect(row.lifecycle).toEqual({
      futureField: 'kept', deprecatedBy: 'bit.stopped', deprecatedAt: 't1', deprecatedReason: 'Source Bit stopped: SIGTERM', instanceId: 'i1',
    });

    row = merge(row, { status: 'active', lifecycle: lifecycleForReactivation(row.lifecycle, { at: 't2', instanceId: 'i2' }) });
    expect(row.lifecycle).toEqual({ futureField: 'kept', reactivatedAt: 't2', instanceId: 'i2' });

    row = merge(row, { status: 'degraded', lifecycle: lifecycleForDegradation(row.lifecycle, { at: 't3', reason: 'No heartbeat', instanceId: 'i2' }) });
    expect(row.lifecycle).toEqual({
      futureField: 'kept', reactivatedAt: 't2', instanceId: 'i2', degradedBy: 'heartbeat.timeout', degradedAt: 't3', degradedReason: 'No heartbeat',
    });

    row = merge(row, { status: 'active', lifecycle: lifecycleForRecovery(row.lifecycle, { at: 't4' }) });
    expect(row.lifecycle).toEqual({ futureField: 'kept', reactivatedAt: 't2', instanceId: 'i2', recoveredAt: 't4' });
  });

  it('a Bit stop while degraded replaces the degradation markers with the deprecation markers', () => {
    const degraded = lifecycleForDegradation(undefined, { at: 't1', reason: 'silent', instanceId: 'i1' });
    expect(lifecycleForBitStopped(degraded, { at: 't2', reason: 'stopped', instanceId: 'i1' })).toEqual({
      deprecatedBy: 'bit.stopped', deprecatedAt: 't2', deprecatedReason: 'stopped', instanceId: 'i1',
    });
  });

  it('a restart of a degraded Bit clears the degradation markers too', () => {
    const degraded = lifecycleForDegradation(undefined, { at: 't1', reason: 'silent', instanceId: 'i1' });
    expect(lifecycleForReactivation(degraded, { at: 't2', instanceId: 'i2' })).toEqual({ reactivatedAt: 't2', instanceId: 'i2' });
  });

  it('never returns the previous object (callers can compare old and new safely)', () => {
    const prev: ToolLifecycleInfo = { instanceId: 'i1' };
    const next = lifecycleForRecovery(prev, { at: 't' });
    expect(next).not.toBe(prev);
    expect(prev).toEqual({ instanceId: 'i1' });
  });
});
