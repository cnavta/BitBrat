/**
 * ToolRegistry removal observer (Sprint 71, BL-009): deleteTool notifies AFTER a successful delete of an
 * existing row (origin + cause), never for missing rows, and observer failures never fail the delete.
 */
import { ToolRegistry } from '../tool-registry';
import { FakeDocumentStore } from '../../lifecycle/__fixtures__/fake-document-store';

const COLLECTION = 'platform_tool_registry';
const logger: any = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };

describe('ToolRegistry.deleteTool removal observer (BL-009)', () => {
  let store: FakeDocumentStore;
  let registry: ToolRegistry;
  let observer: jest.Mock;

  beforeEach(() => {
    store = new FakeDocumentStore();
    registry = new ToolRegistry(store, logger);
    observer = jest.fn((removed: { id: string }) => {
      // The row must already be gone when the observer runs (event after write).
      expect(store.peek(COLLECTION, removed.id)).toBeUndefined();
    });
    registry.setRemovalObserver(observer);
    store.seed(COLLECTION, 'mcp:a', { id: 'mcp:a', canonicalName: 'a', source: 'mcp', sourceMetadata: { mcpServer: { name: 'utility' } } });
  });

  it('notifies with origin and default admin cause', async () => {
    await registry.deleteTool('mcp:a');
    expect(observer).toHaveBeenCalledWith({ id: 'mcp:a', origin: 'utility' }, { reason: 'deleted', removedBy: 'tool-orchestrator', trigger: 'admin' });
  });

  it('passes the caller-provided cause', async () => {
    await registry.deleteTool('mcp:a', { trigger: 'admin', removedBy: 'admin', reason: 'composition deleted (version 2)' });
    expect(observer).toHaveBeenCalledWith(expect.anything(), { trigger: 'admin', removedBy: 'admin', reason: 'composition deleted (version 2)' });
  });

  it('does not notify for a row that did not exist', async () => {
    await registry.deleteTool('mcp:missing');
    expect(observer).not.toHaveBeenCalled();
  });

  it('an observer failure never fails the delete', async () => {
    observer.mockImplementation(() => { throw new Error('bus down'); });
    await expect(registry.deleteTool('mcp:a')).resolves.toBeUndefined();
    expect(store.peek(COLLECTION, 'mcp:a')).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ toolId: 'mcp:a', error: 'bus down' }), 'tool_registry.removal_observer_failed');
  });

  it('a failed delete notifies nothing', async () => {
    jest.spyOn(store, 'delete').mockRejectedValue(new Error('db down'));
    await expect(registry.deleteTool('mcp:a')).rejects.toThrow('db down');
    expect(observer).not.toHaveBeenCalled();
  });

  it('duplicate resolution reports dedupe as the cause', async () => {
    store.seed(COLLECTION, 'internal:a', { id: 'internal:a', canonicalName: 'a', source: 'internal', sourceMetadata: {} });
    await registry.resolveConflict('internal:a', 'internal');
    expect(observer).toHaveBeenCalledWith({ id: 'mcp:a', origin: 'utility' }, expect.objectContaining({ trigger: 'dedupe', removedBy: 'tool-orchestrator' }));
  });

  it('without an observer, delete does not read the row first', async () => {
    registry.setRemovalObserver(undefined);
    const get = jest.spyOn(store, 'get');
    await registry.deleteTool('mcp:a');
    expect(get).not.toHaveBeenCalled();
  });
});
