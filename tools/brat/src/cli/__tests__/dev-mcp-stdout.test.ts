/**
 * Sprint 74 (BL-005): cmdDevMcp() reserves stdout for the MCP protocol before
 * it creates a logger, whichever entry point calls it (oclif command or the
 * legacy CLI).
 */

const mockDestinationsAtCreation: string[] = [];
const mockStart = jest.fn().mockResolvedValue(undefined);

jest.mock('../../orchestration/logger', () => {
  const actual = jest.requireActual('../../orchestration/logger');
  return {
    ...actual,
    createLogger: (opts: Record<string, unknown> = {}) => {
      mockDestinationsAtCreation.push(actual.getDefaultLogDestination());
      return actual.createLogger({ ...opts, level: 'silent' });
    },
  };
});

jest.mock('../../dev-mcp/server', () => ({
  DevMcpServer: jest.fn().mockImplementation(() => ({ start: mockStart, shutdown: jest.fn() })),
}));

import { cmdDevMcp } from '../dev-mcp';
import { reserveStdoutForProtocol } from '../../dev-mcp/stdio-guard';
import { getDefaultLogDestination } from '../../orchestration/logger';

describe('cmdDevMcp: stdout is reserved for the MCP protocol', () => {
  const savedToken = process.env.MCP_DEV_TOKEN;
  let listenersBefore: { SIGINT: Function[]; SIGTERM: Function[] };
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    mockDestinationsAtCreation.length = 0;
    process.env.MCP_DEV_TOKEN = 'cmd-dev-mcp-test-token';
    listenersBefore = { SIGINT: process.listeners('SIGINT'), SIGTERM: process.listeners('SIGTERM') };
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    // Undo the redirection and remove the signal handlers cmdDevMcp registered.
    reserveStdoutForProtocol()();
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      for (const listener of process.listeners(signal)) {
        if (!listenersBefore[signal].includes(listener)) process.removeListener(signal, listener as any);
      }
    }
    errorSpy.mockRestore();
    if (savedToken === undefined) delete process.env.MCP_DEV_TOKEN;
    else process.env.MCP_DEV_TOKEN = savedToken;
  });

  it('switches the log destination to stderr before its first logger exists', async () => {
    expect(getDefaultLogDestination()).toBe('stdout');

    await cmdDevMcp('start', { context: 'local' });

    expect(mockStart).toHaveBeenCalledTimes(1);
    expect(mockDestinationsAtCreation.length).toBeGreaterThan(0);
    expect(mockDestinationsAtCreation).toEqual(mockDestinationsAtCreation.map(() => 'stderr'));
  });

  it('sends console.log to stderr for the tools that still use it', async () => {
    await cmdDevMcp('start', { context: 'local' });
    errorSpy.mockClear();

    console.log('tool output');

    expect(errorSpy).toHaveBeenCalledWith('tool output');
  });
});
