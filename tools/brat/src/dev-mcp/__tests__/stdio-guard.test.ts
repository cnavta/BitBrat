/**
 * Sprint 74 (BL-005): reserveStdoutForProtocol() moves console output and new
 * loggers off stdout.
 */

import { reserveStdoutForProtocol } from '../stdio-guard';
import { getDefaultLogDestination } from '../../orchestration/logger';

describe('reserveStdoutForProtocol', () => {
  let undo: (() => void) | undefined;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    undo?.();
    undo = undefined;
    errorSpy.mockRestore();
  });

  it('leaves stdout as the default until it is called', () => {
    expect(getDefaultLogDestination()).toBe('stdout');
  });

  it('sends console.log, console.info and console.debug to console.error', () => {
    const originalLog = console.log;
    undo = reserveStdoutForProtocol();

    console.log('from log', 1);
    console.info('from info');
    console.debug('from debug');

    expect(console.log).not.toBe(originalLog);
    expect(errorSpy.mock.calls).toEqual([['from log', 1], ['from info'], ['from debug']]);
  });

  it('makes stderr the default destination for loggers created afterwards', () => {
    undo = reserveStdoutForProtocol();
    expect(getDefaultLogDestination()).toBe('stderr');
  });

  it('is idempotent and can be undone', () => {
    const originalLog = console.log;
    undo = reserveStdoutForProtocol();
    const redirected = console.log;

    expect(reserveStdoutForProtocol()).toBe(undo);
    expect(console.log).toBe(redirected);

    undo();
    undo = undefined;
    expect(console.log).toBe(originalLog);
    expect(getDefaultLogDestination()).toBe('stdout');
  });
});
