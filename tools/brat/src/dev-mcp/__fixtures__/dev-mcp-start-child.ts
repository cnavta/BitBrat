/**
 * Test fixture: runs the real `brat dev-mcp start` command class in its own
 * process, from source, so that a test can speak MCP to it over real stdio.
 *
 * Started by tools/brat/src/dev-mcp/__tests__/stdout-protocol.test.ts with
 *   node -r <__fixtures__/register-ts.js> <this file> [dev-mcp start flags]
 */
import * as path from 'path';
import DevMcpStart from '../../oclif-commands/dev-mcp/start';
import { ContextResolver } from '../../context/context-resolver';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');

/**
 * BratCommand derives the repository root from the compiled layout (dist/...),
 * which is one directory deeper than the source layout. The only change this
 * subclass makes is to hand the command a resolver for the real root; logging,
 * flags and the server are the command's own.
 */
class DevMcpStartFromSource extends DevMcpStart {
  public override async init(): Promise<void> {
    this.getDeps({ contextResolver: new ContextResolver(REPO_ROOT) });
    await super.init();
  }
}

DevMcpStartFromSource.run(process.argv.slice(2)).catch((error: unknown) => {
  process.stderr.write(`dev-mcp-start-child failed: ${error instanceof Error ? error.stack : String(error)}\n`);
  process.exit(1);
});
