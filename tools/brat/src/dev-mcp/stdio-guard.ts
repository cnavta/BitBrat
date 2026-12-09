/**
 * Keeps stdout free for the MCP protocol.
 *
 * `brat dev-mcp start` speaks JSON-RPC over stdio: every line on stdout must be
 * a protocol message. Anything else (log lines, console.log output) has to go to
 * stderr, where MCP clients collect it as server diagnostics.
 */

import { setDefaultLogDestination } from '../orchestration/logger';

const STDOUT_CONSOLE_METHODS = ['log', 'info', 'debug'] as const;

let restore: (() => void) | undefined;

/**
 * Route loggers created from now on, and console.log/info/debug, to stderr.
 * Call it before the first logger is created. Calling it again has no effect.
 *
 * @returns a function that undoes the change (used by tests)
 */
export function reserveStdoutForProtocol(): () => void {
  if (restore) return restore;

  setDefaultLogDestination('stderr');

  const original: Partial<Record<(typeof STDOUT_CONSOLE_METHODS)[number], (...args: any[]) => void>> = {};
  for (const method of STDOUT_CONSOLE_METHODS) {
    original[method] = console[method];
    console[method] = (...args: any[]) => console.error(...args);
  }

  restore = () => {
    for (const method of STDOUT_CONSOLE_METHODS) {
      console[method] = original[method]!;
    }
    setDefaultLogDestination('stdout');
    restore = undefined;
  };
  return restore;
}
