/**
 * Sprint 74 (BL-005): `brat dev-mcp start` keeps stdout for the MCP protocol.
 *
 * The server speaks JSON-RPC over stdio, so a log line on stdout is a protocol
 * violation. This test starts the real command in a child process, speaks MCP
 * to it over real pipes, and checks every line the child wrote to stdout.
 */

import { spawn, ChildProcessWithoutNullStreams } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const CHILD = path.resolve(__dirname, '../__fixtures__/dev-mcp-start-child.ts');
const REGISTER_TS = path.resolve(__dirname, '../__fixtures__/register-ts.js');
const TOKEN = 'stdout-protocol-test-token-7f3a';

interface Session {
  child: ChildProcessWithoutNullStreams;
  stdoutLines: string[];
  stderr: () => string;
  request: (method: string, params: unknown) => Promise<any>;
  notify: (method: string) => void;
  exited: Promise<number | null>;
}

function isProtocolLine(line: string): boolean {
  try {
    const parsed = JSON.parse(line);
    return parsed !== null && typeof parsed === 'object' && parsed.jsonrpc === '2.0';
  } catch {
    return false;
  }
}

function startServer(auditLog: string): Session {
  const env: NodeJS.ProcessEnv = { ...process.env, MCP_DEV_TOKEN: TOKEN, LOG_LEVEL: 'info' };
  delete env.JEST_WORKER_ID;
  delete env.MCP_AUTH_TOKEN;

  const child = spawn(
    process.execPath,
    ['-r', REGISTER_TS, CHILD, '--context', 'local', '--audit-log', auditLog],
    { cwd: REPO_ROOT, env, stdio: ['pipe', 'pipe', 'pipe'] }
  );

  const stdoutLines: string[] = [];
  const waiting = new Map<number, { resolve: (message: any) => void; reject: (error: Error) => void }>();
  let buffered = '';
  let stderr = '';
  let nextId = 1;

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buffered += chunk;
    let newline = buffered.indexOf('\n');
    while (newline >= 0) {
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      stdoutLines.push(line);
      if (isProtocolLine(line)) {
        const message = JSON.parse(line);
        waiting.get(message.id)?.resolve(message);
        waiting.delete(message.id);
      }
      newline = buffered.indexOf('\n');
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    stderr += chunk;
  });

  const exited = new Promise<number | null>((resolve) => {
    child.on('close', (code) => {
      // A line without a final newline would otherwise go unchecked.
      if (buffered.length > 0) stdoutLines.push(buffered);
      for (const pending of waiting.values()) {
        pending.reject(new Error(`server exited with code ${code} before it answered; stderr:\n${stderr.slice(-2000)}`));
      }
      waiting.clear();
      resolve(code);
    });
  });

  const request = (method: string, params: unknown): Promise<any> => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`no answer to ${method} within 40 s; stderr so far:\n${stderr.slice(-2000)}`)),
        40_000
      );
      waiting.set(id, {
        resolve: (message) => {
          clearTimeout(timer);
          resolve(message);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  };

  const notify = (method: string): void => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`);
  };

  return { child, stdoutLines, stderr: () => stderr, request, notify, exited };
}

describe('brat dev-mcp start: stdout carries only the MCP protocol', () => {
  let tmpDir: string;
  let session: Session | undefined;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-mcp-stdout-'));
  });

  afterEach(() => {
    if (session && session.child.exitCode === null && session.child.signalCode === null) {
      session.child.kill('SIGKILL');
    }
    session = undefined;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('writes no log line to stdout during startup, a session and shutdown', async () => {
    session = startServer(path.join(tmpDir, 'audit.log'));

    const init = await session.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'stdout-protocol-test', version: '0.0.0' },
    });
    expect(init.result.serverInfo.name).toBe('brat-dev-mcp');
    session.notify('notifications/initialized');

    const listed = await session.request('tools/list', {});
    const toolNames: string[] = listed.result.tools.map((tool: { name: string }) => tool.name);
    expect(toolNames).toEqual(expect.arrayContaining(['message.send', 'event.send']));

    // A call makes the server log on its request path ("Tool called", "Tool failed").
    const called = await session.request('tools/call', { name: 'no.such.tool', arguments: {} });
    expect(called.error !== undefined || called.result?.isError === true).toBe(true);

    session.child.kill('SIGTERM');
    const exitCode = await session.exited;
    expect(exitCode).toBe(0);

    const notProtocol = session.stdoutLines.filter((line) => !isProtocolLine(line));
    expect(notProtocol).toEqual([]);
    expect(session.stdoutLines).toHaveLength(3);

    // The log lines still exist: they are on stderr, including the shutdown lines.
    const stderr = session.stderr();
    expect(stderr).toContain('Starting MCP development server');
    expect(stderr).toContain('Dev MCP server started on stdio');
    expect(stderr).toContain('Tool called');
    expect(stderr).toContain('Dev MCP server shut down');

    // The token is never written to either stream.
    expect(stderr).not.toContain(TOKEN);
    expect(session.stdoutLines.join('\n')).not.toContain(TOKEN);
  }, 90_000);

  it('exits by itself when the client closes stdin', async () => {
    session = startServer(path.join(tmpDir, 'audit.log'));

    const init = await session.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'stdout-protocol-test', version: '0.0.0' },
    });
    expect(init.result.serverInfo.name).toBe('brat-dev-mcp');

    session.child.stdin.end();
    let timer: NodeJS.Timeout | undefined;
    const exitCode = await Promise.race([
      session.exited,
      new Promise<string>((resolve) => {
        timer = setTimeout(() => resolve('still running after 15 s'), 15_000);
      }),
    ]);
    clearTimeout(timer);
    expect(exitCode).toBe(0);
    expect(session.stdoutLines.filter((line) => !isProtocolLine(line))).toEqual([]);
  }, 90_000);
});
