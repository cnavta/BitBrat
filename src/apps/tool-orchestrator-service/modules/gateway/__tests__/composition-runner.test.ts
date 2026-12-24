/**
 * Sprint 381: the spec-aware composition runner, driven by the real
 * examples/compositions/image-generate-with-notes.yaml (steps, `with`, `if`, `return`).
 */

import * as fs from 'fs';
import * as path from 'path';
import { CompositionParser } from '../../../../../common/composition/parser';
import { CompositionCompiler } from '../../../../../common/composition/compiler';
import type { CompiledComposition } from '../../../../../common/composition/types';
import type { ToolExecutionContext } from '../../../../../types/tools';
import type { ToolRegistryDocument } from '../../types/tool-registry-document';
import type { ToolResult } from '../tool-gateway.interface';
import { createCompositionRunner } from '../composition-runner';

const YAML_PATH = path.join(__dirname, '../../../../../../examples/compositions/image-generate-with-notes.yaml');

const logger = { trace: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };

function compile(): CompiledComposition {
  const def = new CompositionParser().parse(fs.readFileSync(YAML_PATH, 'utf8'));
  const registry = { getTool: (id: string) => ({ id }) };
  return new CompositionCompiler(registry as any, logger as any).compile(def);
}

const tool = { id: 'image.generate_with_notes', canonicalName: 'image.generate_with_notes' } as ToolRegistryDocument;

const context: ToolExecutionContext = {
  userRoles: ['user'],
  userId: 'twitch:12345',
  modelId: 'gpt-4',
  correlationId: 'corr-1',
  sessionId: 'sess-1',
};

const text = (t: string, isError = false): ToolResult => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError } : {}) });

const NOTES_KEY = 'user.fact.twitch:12345.notes';
/** state.get's real text: one entry per key, a StateSnapshot or null (src/apps/state-engine.ts). */
const stateText = (value: string | null) =>
  JSON.stringify({ [NOTES_KEY]: value === null ? null : { value, updatedAt: '2026-12-19T00:00:00Z', updatedBy: 'test', version: 1 } });

function setup(stateReply: string, imageResult: ToolResult | Error = text('https://img/1.png')) {
  const executeTool = jest.fn(async (toolId: string, _args: unknown, _ctx: ToolExecutionContext) => {
    if (toolId === 'mcp:state.get') return text(stateReply);
    if (toolId === 'mcp:image.generate') {
      if (imageResult instanceof Error) throw imageResult;
      return imageResult;
    }
    throw new Error(`unexpected tool ${toolId}`);
  });
  const getCompiled = jest.fn(async () => compile());
  return { executeTool, getCompiled, run: createCompositionRunner({ getCompiled, executeTool, logger }) };
}

describe('createCompositionRunner (image.generate_with_notes)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('passes each step its own `with` arguments and returns the spec `return`', async () => {
    const { executeTool, getCompiled, run } = setup(stateText('likes cats'));

    const result = await run(tool, { description: 'a red fox' }, context);

    expect(result.isError).toBeFalsy();
    expect(JSON.parse(result.content[0].text!)).toEqual({ imageUrl: 'https://img/1.png' });
    expect(getCompiled).toHaveBeenCalledWith('image.generate_with_notes');
    expect(executeTool).toHaveBeenCalledTimes(2);
    expect(executeTool).toHaveBeenNthCalledWith(1, 'mcp:state.get', { keys: [NOTES_KEY] }, context);
    expect(executeTool).toHaveBeenNthCalledWith(2, 'mcp:image.generate', { prompt: 'likes cats a red fox' }, context);
  });

  it('uses only the description when there are no notes', async () => {
    const { executeTool, run } = setup(stateText(null));

    const result = await run(tool, { description: 'a red fox' }, context);

    expect(result.isError).toBeFalsy();
    expect(executeTool).toHaveBeenNthCalledWith(2, 'mcp:image.generate', { prompt: 'a red fox' }, context);
  });

  it('reads the notes of whoever calls, never another user\'s', async () => {
    const { executeTool, run } = setup(stateText('likes cats')); // the reply holds twitch:12345's notes
    const other = { ...context, userId: 'discord:777' };

    const result = await run(tool, { description: 'a red fox' }, other);

    expect(result.isError).toBeFalsy();
    expect(executeTool).toHaveBeenNthCalledWith(1, 'mcp:state.get', { keys: ['user.fact.discord:777.notes'] }, other);
    expect(executeTool).toHaveBeenNthCalledWith(2, 'mcp:image.generate', { prompt: 'a red fox' }, other);
  });

  it('works without notes when the caller is unknown', async () => {
    const { executeTool, run } = setup(JSON.stringify({ 'user.fact..notes': null }));
    const unknown = { ...context, userId: undefined };

    const result = await run(tool, { description: 'a red fox' }, unknown);

    expect(result.isError).toBeFalsy();
    expect(executeTool).toHaveBeenNthCalledWith(2, 'mcp:image.generate', { prompt: 'a red fox' }, unknown);
  });

  it('rejects input that fails the composition inputSchema without calling any tool', async () => {
    const { executeTool, run } = setup(stateText(null));

    const result = await run(tool, {}, context);

    expect(result.isError).toBe(true);
    expect(executeTool).not.toHaveBeenCalled();
  });

  it('reports a step that returns isError, with its text', async () => {
    const { run } = setup(stateText(null), text('quota exceeded', true));

    const result = await run(tool, { description: 'a red fox' }, context);

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('steps[image]');
    expect(result.content[0].text).toContain('mcp:image.generate: quota exceeded');
  });

  it('reports a step that throws (for example an RBAC denial in the gateway)', async () => {
    const { run } = setup(stateText(null), new Error('Access denied: model'));

    const result = await run(tool, { description: 'a red fox' }, context);

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('mcp:image.generate: Access denied: model');
  });

  it('reports a composition with no stored definition', async () => {
    const executeTool = jest.fn();
    const run = createCompositionRunner({ getCompiled: async () => null, executeTool, logger });

    const result = await run(tool, { description: 'x' }, context);

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('has no stored definition');
    expect(executeTool).not.toHaveBeenCalled();
  });
});
