/** RegistryWatcher passes the Sprint 72 external fields through unchanged (BL-006). */
import { RegistryWatcher } from '../registry-watcher';
import type { McpServerConfig } from '../types';

const logger = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn(), trace: jest.fn() };

describe('RegistryWatcher with external records', () => {
  it('passes kind, toolFilter and lastImport to onServerActive, and Bit records unchanged', async () => {
    let emit: (configs: McpServerConfig[]) => void = () => undefined;
    const store = { watch: (cb: (c: McpServerConfig[]) => void) => { emit = cb; return () => undefined; } };
    const onServerActive = jest.fn(async () => undefined);
    const watcher = new RegistryWatcher({ getLogger: () => logger } as any, { store, onServerActive, onServerInactive: jest.fn(async () => undefined) });
    watcher.start();
    const ext: McpServerConfig = {
      name: 'ext-fixture', kind: 'external', transport: 'sse', url: 'http://fixture:8080/mcp', toolFilter: ['echo'],
      requiredRoles: ['admin'], env: { Authorization: 'Bearer ${EXTERNAL_MCP_FIXTURE_TOKEN}' },
      lastImport: { correlationId: 'req-1', at: '2026-12-04T15:00:00.000Z' },
    };
    const bitRecord: McpServerConfig = { name: 'utility', transport: 'sse', url: 'http://utility.bitbrat.local:3000/mcp' };
    emit([ext, bitRecord]);
    expect(onServerActive).toHaveBeenCalledWith(ext);
    expect(onServerActive).toHaveBeenCalledWith(bitRecord);
    expect((onServerActive.mock.calls as any[]).find(([c]) => c.name === 'utility')[0]).not.toHaveProperty('kind');

    onServerActive.mockClear();
    emit([ext, bitRecord]); // unchanged: no reconnect
    expect(onServerActive).not.toHaveBeenCalled();
    emit([{ ...ext, toolFilter: ['echo', 'add'] }, bitRecord]); // filter change reconnects
    expect(onServerActive).toHaveBeenCalledTimes(1);
    watcher.stop();
  });
});
