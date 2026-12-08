/**
 * Sprint 74 (BL-008): logger calls in tool-orchestrator take the message first.
 *
 * The platform logger (src/common/logging.ts) is `logger.info(msg, context)`. Five modules were
 * written in pino's order, `logger.info({ ...context }, 'event.name')`. The platform logger then
 * printed the context object as `msg` and spread the event name into numbered character keys, so
 * no log query by event name could find these lines.
 *
 * Two checks:
 *   1. a line captured from the real platform logger has a string `msg` and named fields;
 *   2. no logger call under src/apps/tool-orchestrator-service/ (or in the service entry file)
 *      passes an object literal as its first argument.
 */

import * as fs from 'fs';
import * as path from 'path';
import ts from 'typescript';

import { Logger } from '../../../common/logging';
import { ToolRegistry } from '../modules/registry/tool-registry';
import { FakeDocumentStore } from '../modules/lifecycle/__fixtures__/fake-document-store';

const SERVICE_DIR = path.resolve(__dirname, '..');
const SERVICE_ENTRY = path.resolve(__dirname, '../../tool-orchestrator-service.ts');
const LEVELS = new Set(['trace', 'debug', 'info', 'warn', 'error', 'fatal']);

interface Offence {
  file: string;
  line: number;
  call: string;
}

/** Logger calls whose first argument is an object literal, in one source text. */
export function objectFirstLoggerCalls(fileName: string, source: string): Offence[] {
  const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const offences: Offence[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      LEVELS.has(node.expression.name.text) &&
      /logger(\(\))?$/i.test(node.expression.expression.getText(sourceFile)) &&
      node.arguments.length > 0 &&
      ts.isObjectLiteralExpression(node.arguments[0])
    ) {
      offences.push({
        file: fileName,
        line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
        call: node.getText(sourceFile).split('\n')[0].slice(0, 80),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return offences;
}

function productionSources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === '__fixtures__' || entry.name === 'node_modules') continue;
      out.push(...productionSources(full));
    } else if (entry.name.endsWith('.ts') && !/\.(test|spec|d)\.ts$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('tool-orchestrator logger calls take the message first (Sprint 74 BL-008)', () => {
  describe('a line written by ToolRegistry through the platform logger', () => {
    const lines: Array<Record<string, unknown>> = [];

    beforeAll(async () => {
      const capture = (line?: unknown): void => {
        lines.push(JSON.parse(String(line)));
      };
      const spies = (['log', 'debug', 'warn', 'error'] as const).map((method) =>
        jest.spyOn(console, method).mockImplementation(capture as (...args: unknown[]) => void)
      );
      try {
        const registry = new ToolRegistry(new FakeDocumentStore() as any, new Logger('debug'));
        await registry.queryToolsByNamespaces(['platform', 'domain']);
      } finally {
        spies.forEach((spy) => spy.mockRestore());
      }
    });

    const line = (): Record<string, unknown> => {
      const found = lines.find((entry) => entry.msg === 'tool_registry.query_by_namespaces');
      if (!found) throw new Error(`no tool_registry.query_by_namespaces line among: ${JSON.stringify(lines)}`);
      return found;
    };

    it('has the event name as a string msg', () => {
      expect(typeof line().msg).toBe('string');
      expect(line().msg).toBe('tool_registry.query_by_namespaces');
    });

    it('has the context as named fields', () => {
      expect(line()).toMatchObject({ namespaces: ['platform', 'domain'], toolCount: 0 });
    });

    it('has no numbered character keys on any captured line', () => {
      expect(lines.length).toBeGreaterThan(0);
      for (const entry of lines) {
        expect(Object.keys(entry).filter((key) => /^\d+$/.test(key))).toEqual([]);
        expect(typeof entry.msg).toBe('string');
      }
    });
  });

  describe('source guard', () => {
    it('recognises the pino order and accepts the platform order', () => {
      const pinoOrder = "this.logger.info({ toolId }, 'tool_registry.tool_registered');";
      const objectOnly = 'logger.warn({\n  status: 500,\n});';
      const viaGetter = "this.getLogger().error({ error }, 'x.failed');";
      const platformOrder = "this.logger.info('tool_registry.tool_registered', { toolId });";
      const notALogger = "metrics.info({ a: 1 }, 'x');";

      expect(objectFirstLoggerCalls('a.ts', pinoOrder)).toHaveLength(1);
      expect(objectFirstLoggerCalls('a.ts', objectOnly)).toHaveLength(1);
      expect(objectFirstLoggerCalls('a.ts', viaGetter)).toHaveLength(1);
      expect(objectFirstLoggerCalls('a.ts', platformOrder)).toEqual([]);
      expect(objectFirstLoggerCalls('a.ts', notALogger)).toEqual([]);
    });

    it('finds no logger call with an object literal as its first argument', () => {
      const files = [...productionSources(SERVICE_DIR), SERVICE_ENTRY];
      // A wrong path would make this check pass without reading anything.
      expect(files.length).toBeGreaterThan(20);
      expect(files).toContain(path.join(SERVICE_DIR, 'modules/registry/tool-registry.ts'));

      const offences = files.flatMap((file) =>
        objectFirstLoggerCalls(path.relative(path.resolve(SERVICE_DIR, '../../..'), file), fs.readFileSync(file, 'utf8'))
      );

      expect(offences.map((o) => `${o.file}:${o.line} ${o.call}`)).toEqual([]);
    });
  });
});
