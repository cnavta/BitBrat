/**
 * "Copy for agent" (technical-architecture.md 8.3 and 9): the dev MCP tool and the JSON arguments that ask the same
 * question as the page the operator is looking at. Parameters map one to one to the inquiry (`q` is `query`,
 * `ns` is `namespace`, `sel` is `selection`); nothing is matched or classified here.
 */
import type { Inquiry } from '@contracts';

export type AgentView = 'catalog' | 'compare' | 'inspect';

export interface AgentCall {
  tool: 'tools.catalog' | 'tools.compare' | 'tools.inspect';
  arguments: Record<string, string | boolean>;
}

/** Leaves out what is not set; `context` is the environment the page serves. */
function clean(entries: Array<[string, string | boolean | undefined]>): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (const [key, value] of entries) if (value !== undefined && value !== '') out[key] = value;
  return out;
}

export function agentCall(view: AgentView, inquiry: Inquiry, context: string): AgentCall {
  switch (view) {
    case 'catalog':
      return {
        tool: 'tools.catalog',
        arguments: clean([['context', context], ['query', inquiry.q], ['namespace', inquiry.ns], ['source', inquiry.source], ['status', inquiry.status], ['a', inquiry.a], ['b', inquiry.b]]),
      };
    case 'compare':
      // The tool shows differences only unless told otherwise, so the page's choice is always written out.
      return { tool: 'tools.compare', arguments: clean([['context', context], ['a', inquiry.a], ['b', inquiry.b], ['differencesOnly', inquiry.diff === true]]) };
    case 'inspect':
      return { tool: 'tools.inspect', arguments: clean([['context', context], ['selection', inquiry.sel], ['a', inquiry.a], ['b', inquiry.b]]) };
  }
}

/** The text that is copied: the tool name, then the arguments as indented JSON. */
export function agentCallText(call: AgentCall): string {
  return `${call.tool}\n${JSON.stringify(call.arguments, null, 2)}`;
}
