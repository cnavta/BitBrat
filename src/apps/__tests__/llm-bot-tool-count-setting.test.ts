/**
 * Sprint 74 (BL-012): llm-bot reads LLM_TOOL_COUNT_WARN once at startup. An invalid value means
 * the default (100) and one warning, not a failed start and not a warning per request.
 */
jest.mock('../../services/message-bus', () => ({
  createMessagePublisher: jest.fn(() => ({
    publishJson: jest.fn(async () => 'msg-id'),
    flush: jest.fn(async () => {}),
  })),
  createMessageSubscriber: jest.fn(() => ({
    subscribe: jest.fn(async () => async () => {}),
  })),
}));

import { Logger } from '../../common/logging';
import { createApp } from '../llm-bot-service';

const SETTING = 'LLM_TOOL_COUNT_WARN';

describe('llm-bot startup: LLM_TOOL_COUNT_WARN', () => {
  const saved = process.env[SETTING];
  let warn: jest.SpyInstance;
  const invalidSettingWarnings = () =>
    warn.mock.calls.filter(([msg, context]) => msg === 'config.numeric_setting.invalid' && context?.setting === SETTING);

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn');
  });

  afterEach(() => {
    warn.mockRestore();
    if (saved === undefined) delete process.env[SETTING]; else process.env[SETTING] = saved;
  });

  it('starts with the default and one warning when the value is invalid', () => {
    process.env[SETTING] = 'lots';
    expect(() => createApp()).not.toThrow();

    expect(invalidSettingWarnings()).toHaveLength(1);
    expect(invalidSettingWarnings()[0][1]).toMatchObject({ value: 'lots', usingDefault: 100 });
  });

  it.each([[undefined], ['250'], ['0']])('starts without a warning for %j', (value) => {
    if (value === undefined) delete process.env[SETTING]; else process.env[SETTING] = value;
    expect(() => createApp()).not.toThrow();

    expect(invalidSettingWarnings()).toHaveLength(0);
  });
});
