/** Debounced tool-list refresh (Sprint 72, BL-013). */
import { ToolListRefresher } from '../tool-list-refresher';

const logger = { info: jest.fn(), warn: jest.fn(), debug: jest.fn() };

describe('ToolListRefresher', () => {
  beforeEach(() => { jest.useFakeTimers(); jest.clearAllMocks(); });
  afterEach(() => jest.useRealTimers());

  it('a burst of notifications produces exactly one refresh after the debounce window', async () => {
    const refresh = jest.fn(async () => ({ ok: true, total: 3 }));
    const r = new ToolListRefresher({ refresh, logger, debounceMs: 5000 });
    for (let i = 0; i < 10; i++) r.notify({ i });
    jest.advanceTimersByTime(4999);
    expect(refresh).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(20_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('a notification during a refresh schedules exactly one more', async () => {
    let release!: () => void;
    const refresh = jest.fn()
      .mockImplementationOnce(() => new Promise((res) => { release = () => res({ ok: true }); }))
      .mockResolvedValue({ ok: true });
    const r = new ToolListRefresher({ refresh, logger, debounceMs: 5000 });
    r.notify();
    await jest.advanceTimersByTimeAsync(5000);
    expect(refresh).toHaveBeenCalledTimes(1);
    r.notify();
    r.notify();
    release();
    await jest.advanceTimersByTimeAsync(5000);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('a failed refresh is logged at warn (the client keeps its previous list) and later events refresh again', async () => {
    const refresh = jest.fn()
      .mockResolvedValueOnce({ ok: false, error: 'tools/list timed out' })
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue({ ok: true });
    const r = new ToolListRefresher({ refresh, logger, debounceMs: 100 });
    for (let i = 0; i < 3; i++) {
      r.notify();
      await jest.advanceTimersByTimeAsync(100);
    }
    expect(logger.warn).toHaveBeenCalledWith('tool_refresh.failed_kept_previous', { error: 'tools/list timed out' });
    expect(logger.warn).toHaveBeenCalledWith('tool_refresh.failed_kept_previous', { error: 'boom' });
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it('stop() cancels a pending refresh and ignores later notifications', async () => {
    const refresh = jest.fn(async () => ({ ok: true }));
    const r = new ToolListRefresher({ refresh, logger, debounceMs: 100 });
    r.notify();
    r.stop();
    r.notify();
    await jest.advanceTimersByTimeAsync(1000);
    expect(refresh).not.toHaveBeenCalled();
  });
});
