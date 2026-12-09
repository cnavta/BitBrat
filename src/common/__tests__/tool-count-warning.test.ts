/**
 * Sprint 74 (BL-012, D8): the two tool-count settings and the helpers that decide when to warn.
 */
import * as fs from 'fs';
import * as path from 'path';
import { readNumericSetting } from '../tool-lifecycle-config';
import {
  IntervalWarner,
  LLM_TOOL_COUNT_WARN,
  MCP_NAMESPACE_TOOL_COUNT_WARN,
  MCP_NAMESPACE_TOOL_COUNT_WARN_INTERVAL_MS,
  ToolListWarner,
} from '../tool-count-warning';

const names = (n: number, prefix = 'tool') => Array.from({ length: n }, (_, i) => `${prefix}_${i}`);

describe.each([LLM_TOOL_COUNT_WARN, MCP_NAMESPACE_TOOL_COUNT_WARN])('setting $name', (spec) => {
  it('defaults to 100 when unset or empty, without a warning', () => {
    const logger = { warn: jest.fn() };
    expect(readNumericSetting(spec, {}, logger)).toBe(100);
    expect(readNumericSetting(spec, { [spec.name]: '  ' }, logger)).toBe(100);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('takes a positive whole number, and 0 (off)', () => {
    expect(readNumericSetting(spec, { [spec.name]: '250' })).toBe(250);
    expect(readNumericSetting(spec, { [spec.name]: '1' })).toBe(1);
    expect(readNumericSetting(spec, { [spec.name]: '0' })).toBe(0);
  });

  it.each(['lots', '-5', '12.5', '1e999'])('falls back to 100 with one warning for %j', (value) => {
    const logger = { warn: jest.fn() };
    expect(readNumericSetting(spec, { [spec.name]: value }, logger)).toBe(100);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith('config.numeric_setting.invalid', expect.objectContaining({
      setting: spec.name, value, usingDefault: 100,
    }));
  });

  it('is not listed in architecture.yaml (a listed key is required, and the service exits without it)', () => {
    const architecture = fs.readFileSync(path.resolve(__dirname, '../../../architecture.yaml'), 'utf8');
    expect(architecture).not.toContain(spec.name);
  });
});

describe('ToolListWarner (llm-bot: once per distinct tool list)', () => {
  it('says nothing at or below the threshold', () => {
    const warner = new ToolListWarner(100);
    expect(warner.shouldWarn(names(0))).toBe(false);
    expect(warner.shouldWarn(names(99))).toBe(false);
    expect(warner.shouldWarn(names(100))).toBe(false);
  });

  it('warns once for a list above the threshold, however often it is offered', () => {
    const warner = new ToolListWarner(100);
    const list = names(101);
    expect(warner.shouldWarn(list)).toBe(true);
    expect(warner.shouldWarn(list)).toBe(false);
    expect(warner.shouldWarn([...list])).toBe(false);
  });

  it('warns again when the list changes: a tool added, removed or replaced', () => {
    const warner = new ToolListWarner(100);
    expect(warner.shouldWarn(names(102))).toBe(true);
    expect(warner.shouldWarn(names(103))).toBe(true); // added
    expect(warner.shouldWarn(names(101))).toBe(true); // removed
    expect(warner.shouldWarn([...names(100), 'another_tool'])).toBe(true); // same count, other tool
  });

  it('does not warn on every request when two users have different lists', () => {
    const warner = new ToolListWarner(100);
    const forViewer = names(110);
    const forModerator = names(130);
    const warnings = [forViewer, forModerator, forViewer, forModerator, forViewer, forModerator]
      .map((list) => warner.shouldWarn(list));
    expect(warnings).toEqual([true, true, false, false, false, false]);
  });

  it('treats the same tools in another order as the same list, and leaves the given array as it is', () => {
    const warner = new ToolListWarner(2);
    const list = ['c', 'a', 'b'];
    expect(warner.shouldWarn(list)).toBe(true);
    expect(warner.shouldWarn(['a', 'b', 'c'])).toBe(false);
    expect(list).toEqual(['c', 'a', 'b']);
  });

  it('never warns with threshold 0', () => {
    expect(new ToolListWarner(0).shouldWarn(names(5000))).toBe(false);
  });

  it('remembers a bounded number of lists', () => {
    const warner = new ToolListWarner(1, 3);
    for (const prefix of ['a', 'b', 'c']) expect(warner.shouldWarn(names(2, prefix))).toBe(true);
    expect(warner.shouldWarn(names(2, 'a'))).toBe(false); // still remembered
    expect(warner.shouldWarn(names(2, 'd'))).toBe(true); // memory full: it starts again
    expect(warner.shouldWarn(names(2, 'a'))).toBe(true); // forgotten: one repeated warning, no growth
    expect((warner as any).reported.size).toBeLessThanOrEqual(3);
  });
});

describe('IntervalWarner (tool-orchestrator: once per namespace per interval)', () => {
  const clock = () => {
    let t = 1_000_000;
    return { now: () => t, advance: (ms: number) => { t += ms; } };
  };

  it('uses ten minutes unless told otherwise', () => {
    expect(new IntervalWarner(100).intervalMs).toBe(MCP_NAMESPACE_TOOL_COUNT_WARN_INTERVAL_MS);
    expect(MCP_NAMESPACE_TOOL_COUNT_WARN_INTERVAL_MS).toBe(600_000);
  });

  it('says nothing at or below the threshold', () => {
    const warner = new IntervalWarner(100, 1000, clock().now);
    expect(warner.shouldWarn('utility', 100)).toBe(false);
    expect(warner.shouldWarn('utility', 0)).toBe(false);
  });

  it('warns once per interval for one namespace, however many requests arrive', () => {
    const c = clock();
    const warner = new IntervalWarner(100, 1000, c.now);
    expect(warner.shouldWarn('utility', 101)).toBe(true);
    for (let i = 0; i < 500; i++) expect(warner.shouldWarn('utility', 101 + i)).toBe(false);
    c.advance(999);
    expect(warner.shouldWarn('utility', 101)).toBe(false);
    c.advance(1);
    expect(warner.shouldWarn('utility', 101)).toBe(true);
    expect(warner.shouldWarn('utility', 101)).toBe(false);
  });

  it('keeps namespaces apart', () => {
    const warner = new IntervalWarner(100, 1000, clock().now);
    expect(warner.shouldWarn('utility', 150)).toBe(true);
    expect(warner.shouldWarn('domain', 150)).toBe(true);
    expect(warner.shouldWarn('utility', 150)).toBe(false);
  });

  it('never warns with threshold 0', () => {
    expect(new IntervalWarner(0, 1000, clock().now).shouldWarn('utility', 5000)).toBe(false);
  });

  it('remembers a bounded number of namespaces, forgetting the one warned longest ago', () => {
    const c = clock();
    const warner = new IntervalWarner(1, 1000, c.now, 2);
    expect(warner.shouldWarn('a', 2)).toBe(true);
    expect(warner.shouldWarn('b', 2)).toBe(true);
    expect(warner.shouldWarn('c', 2)).toBe(true); // 'a' is forgotten
    expect((warner as any).lastWarnedAt.size).toBe(2);
    expect(warner.shouldWarn('b', 2)).toBe(false);
    expect(warner.shouldWarn('a', 2)).toBe(true);
  });
});
