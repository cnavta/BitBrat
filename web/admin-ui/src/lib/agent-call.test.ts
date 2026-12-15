import { describe, expect, it } from 'vitest';
import { agentCall, agentCallText } from './agent-call';

describe('agentCall', () => {
  it('maps a catalog inquiry one to one, leaving out what is not set', () => {
    expect(agentCall('catalog', { q: 'tavily', ns: 'utility', source: 'mcp', status: 'active', a: 'root', b: 'consumer:llm-bot', sel: 'tool:x', diff: true }, 'staging')).toEqual({
      tool: 'tools.catalog',
      arguments: { context: 'staging', query: 'tavily', namespace: 'utility', source: 'mcp', status: 'active', a: 'root', b: 'consumer:llm-bot' },
    });
    expect(agentCall('catalog', {}, 'staging').arguments).toEqual({ context: 'staging' });
    // An empty value is no value.
    expect(agentCall('catalog', { q: '', ns: '' }, 'staging').arguments).toEqual({ context: 'staging' });
  });

  it('writes differencesOnly out for a comparison, because the tool defaults to true', () => {
    expect(agentCall('compare', { a: 'root', b: 'ns:utility', q: 'x', sel: 'tool:y' }, 'staging')).toEqual({
      tool: 'tools.compare',
      arguments: { context: 'staging', a: 'root', b: 'ns:utility', differencesOnly: false },
    });
    expect(agentCall('compare', { a: 'root', b: 'ns:utility', diff: true }, 'staging').arguments.differencesOnly).toBe(true);
  });

  it('maps an inspection to tools.inspect with selection and the configurations', () => {
    expect(agentCall('inspect', { sel: 'adv:root|a.b', a: 'root', q: 'ignored' }, 'staging')).toEqual({
      tool: 'tools.inspect',
      arguments: { context: 'staging', selection: 'adv:root|a.b', a: 'root' },
    });
  });

  it('formats the copied text as the tool name and indented JSON', () => {
    expect(agentCallText(agentCall('inspect', { sel: 'tool:x' }, 'staging'))).toBe('tools.inspect\n{\n  "context": "staging",\n  "selection": "tool:x"\n}');
  });
});
