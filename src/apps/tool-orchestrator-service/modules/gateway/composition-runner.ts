/**
 * Spec-aware composition runner for tool-orchestrator (Sprint 381).
 *
 * ToolGateway's own composition strategies only see `sourceMetadata.composition.toolIds`, so a
 * sequential composition called every constituent tool with the composition's input and ignored the
 * spec's `with`, `if` and `return`. This runner loads the compiled composition and runs it with
 * CompositionExecutor. Every `call` step goes back through ToolGateway.execute with the caller's
 * context, so per-step RBAC, the status gate, retries and metrics still apply.
 */

import { randomUUID } from 'crypto';
import { CompositionExecutor } from '../../../../common/composition/executor';
import { ExecutionStatus } from '../../../../common/composition/types';
import type { CompiledComposition, ExecutionContext } from '../../../../common/composition/types';
import type { ToolExecutionContext } from '../../../../types/tools';
import type { ToolRegistryDocument } from '../types/tool-registry-document';
import type { ToolResult } from './tool-gateway.interface';
import type { CompositionRunner } from './tool-gateway';

export interface CompositionRunnerDeps {
  /** Latest compiled composition by name (CompositionRegistry.get). */
  getCompiled(name: string): Promise<CompiledComposition | null>;
  /** One constituent tool call; tool-orchestrator passes ToolGateway.execute. */
  executeTool(toolId: string, args: unknown, context: ToolExecutionContext): Promise<ToolResult>;
  logger: any;
}

function errorResult(text: string): ToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

function resultText(result: ToolResult): string {
  return (result.content || [])
    .map((c: any) => (typeof c?.text === 'string' ? c.text : ''))
    .filter(Boolean)
    .join('\n');
}

/**
 * The composition name of a registry row: compositions are registered with id = canonicalName =
 * metadata.name (tool-orchestrator registerCompositionTool).
 */
function compositionName(tool: ToolRegistryDocument): string {
  return tool.canonicalName || tool.id;
}

export function createCompositionRunner(deps: CompositionRunnerDeps): CompositionRunner {
  return async (tool, args, context) => {
    const name = compositionName(tool);
    const compiled = await deps.getCompiled(name);
    if (!compiled) {
      return errorResult(`Composition ${name} has no stored definition`);
    }

    // The step that failed and why; ExecutionResult keeps only "Tool execution failed: <id>".
    let stepFailure: string | undefined;

    // CompositionExecutor resolves tools synchronously; the lookup itself happens in ToolGateway.execute.
    const registry = {
      getTool: (toolId: string) => ({
        id: toolId,
        execute: async (stepArgs: unknown) => {
          let result: ToolResult;
          try {
            result = await deps.executeTool(toolId, stepArgs, context);
          } catch (err) {
            stepFailure = `${toolId}: ${err instanceof Error ? err.message : String(err)}`;
            throw err;
          }
          if (result?.isError) {
            stepFailure = `${toolId}: ${resultText(result) || 'tool returned an error'}`;
            throw new Error(stepFailure);
          }
          return result;
        },
      }),
    };

    const executor = new CompositionExecutor(registry, deps.logger);
    const sessionId = context.sessionId || randomUUID();
    const execContext: ExecutionContext = {
      input: args ?? {},
      // What a spec can read as `namespace: context`. userId is `<platform>:<id>`, as llm-bot sends it.
      context: { userId: context.userId, sessionId, timestamp: new Date().toISOString() },
      sessionId,
      correlationId: context.correlationId || randomUUID(),
      userRoles: context.userRoles || [],
    };

    try {
      const outcome = await executor.execute(compiled, execContext);
      if (outcome.status === ExecutionStatus.SUCCESS) {
        return { content: [{ type: 'text', text: JSON.stringify(outcome.output) }] };
      }
      const where = outcome.errorLocation ? ` at ${outcome.errorLocation}` : '';
      const cause = stepFailure ? ` (${stepFailure})` : '';
      return errorResult(`Composition ${name} failed${where}: ${outcome.error}${cause}`);
    } catch (err) {
      deps.logger?.error?.('tool_gateway.composition_runner.exception', {
        composition: name,
        correlationId: context.correlationId,
        error: err instanceof Error ? err.message : String(err),
      });
      return errorResult(`Composition ${name} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
}
