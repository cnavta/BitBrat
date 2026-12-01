/**
 * Sprint 70: tool-orchestrator Bit lifecycle handling.
 *
 * BL-004: circular-import guard on every discovery path (mcp.registration.v1, RegistryWatcher).
 */

import { ToolOrchestratorServer } from '../../tool-orchestrator-service';
import { features, FF_TOOL_LIFECYCLE_DISCOVERY } from '../../../common/feature-flags';
import { INTERNAL_MCP_REGISTRATION_V1 } from '../../../types/events';

const SELF = 'tool-orchestrator';

describe('tool-orchestrator Bit lifecycle (Sprint 70)', () => {
  const savedServiceName = process.env.SERVICE_NAME;
  let server: ToolOrchestratorServer;
  let s: any; // private-member access for handler-level tests
  let warn: jest.SpyInstance;

  beforeEach(() => {
    process.env.SERVICE_NAME = SELF;
    features.reset();
    server = new ToolOrchestratorServer();
    s = server as any;
    s.mcpServerStore = { upsert: jest.fn().mockResolvedValue(undefined) };
    s.mcpClientManager = {
      connectServer: jest.fn().mockResolvedValue(undefined),
      disconnectServer: jest.fn().mockResolvedValue(undefined),
    };
    s.loadToolsFromRegistry = jest.fn().mockResolvedValue(undefined);
    warn = jest.spyOn(s.getLogger(), 'warn');
  });

  afterEach(async () => {
    await server.close('test');
    features.reset();
    if (savedServiceName === undefined) delete process.env.SERVICE_NAME;
    else process.env.SERVICE_NAME = savedServiceName;
  });

  const registration = (name: string) => ({
    v: '2',
    correlationId: `reg-${name}-1`,
    type: INTERNAL_MCP_REGISTRATION_V1,
    payload: { name, transport: 'sse', url: `http://${name}.bitbrat.local:3000/mcp`, status: 'active' },
  });

  describe('BL-004 circular-import guard', () => {
    it('runs with lifecycle discovery flag OFF (guard is unconditional)', () => {
      expect(features.enabled(FF_TOOL_LIFECYCLE_DISCOVERY)).toBe(false);
      expect(s.serviceName).toBe(SELF);
    });

    it('ignores its own internal.mcp.registration.v1 (no service_registry write)', async () => {
      await s.handleMcpRegistration(registration(SELF));
      expect(s.mcpServerStore.upsert).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        'bit_lifecycle.skipping_self',
        expect.objectContaining({ path: INTERNAL_MCP_REGISTRATION_V1, name: SELF })
      );
    });

    it('still stores registrations from other Bits', async () => {
      await s.handleMcpRegistration(registration('utility'));
      expect(s.mcpServerStore.upsert).toHaveBeenCalledWith(
        'utility',
        expect.objectContaining({ name: 'utility', url: 'http://utility.bitbrat.local:3000/mcp' })
      );
      expect(warn).not.toHaveBeenCalledWith('bit_lifecycle.skipping_self', expect.anything());
    });

    it('RegistryWatcher: does not connect to a persisted self record', async () => {
      await s.handleRegistryServerActive({ name: SELF, url: 'http://tool-orchestrator.bitbrat.local:3000/mcp' });
      expect(s.mcpClientManager.connectServer).not.toHaveBeenCalled();
      expect(s.loadToolsFromRegistry).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        'bit_lifecycle.skipping_self',
        expect.objectContaining({ path: 'registry-watcher', name: SELF })
      );
    });

    it('RegistryWatcher: connects to other servers and refreshes the tool cache', async () => {
      const cfg = { name: 'reflex', url: 'http://reflex.bitbrat.local:3000/mcp', transport: 'sse' };
      await s.handleRegistryServerActive(cfg);
      expect(s.mcpClientManager.connectServer).toHaveBeenCalledWith(cfg);
      expect(s.loadToolsFromRegistry).toHaveBeenCalled();
    });

    it('isSelfImport is false for empty/other names', () => {
      expect(s.isSelfImport(undefined, 'x')).toBe(false);
      expect(s.isSelfImport('', 'x')).toBe(false);
      expect(s.isSelfImport('tool-orchestrator-2', 'x')).toBe(false);
      expect(s.isSelfImport(SELF, 'x')).toBe(true);
    });
  });
});
