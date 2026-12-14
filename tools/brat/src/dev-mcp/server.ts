import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { Server } from "@modelcontextprotocol/server";
import { DevMcpServerOptions } from './types.js';
import { TargetConnectionManager } from './target-manager.js';
import { ToolRouter } from './tool-router.js';
import { AuditLogger } from './audit-logger.js';
import { createLogger, Logger } from '../orchestration/logger';
import { configTools } from './tools/config.js';
import { persistenceTools } from './tools/persistence.js';
import { fleetTools } from './tools/fleet.js';
import { agentDevTools } from './tools/agent-dev.js';
import { messagingTools } from './tools/messaging.js';
import { mcpImportTools } from './tools/mcp-import.js';
import { toolWorkbenchTools } from './tools/tool-workbench.js';
import { existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

/**
 * Find repository root by walking up directory tree
 */
function findRootDir(): string {
  // Start from current directory
  let current = process.cwd();

  while (true) {
    // Check if architecture.yaml exists in current directory
    if (existsSync(resolve(current, 'architecture.yaml'))) {
      return current;
    }

    // Move up one directory
    const parent = dirname(current);

    // Stop if we've reached filesystem root
    if (parent === current) {
      throw new Error('Could not find repository root (architecture.yaml not found)');
    }

    current = parent;
  }
}

/**
 * Dev MCP Server
 *
 * Entry point for the development MCP server. Coordinates:
 * - Target connection management
 * - Tool registration and dispatch
 * - Audit logging
 * - MCP protocol handling
 * Sprint 366: Runtime context switching support.
 */
export class DevMcpServer {
  private server: Server;
  private targetManager: TargetConnectionManager;
  private toolRouter: ToolRouter;
  private auditLogger: AuditLogger;
  private logger: Logger;
  private transport?: StdioServerTransport;
  private defaultContext?: string; // Sprint 366: Default context for fallback

  constructor(options: DevMcpServerOptions = {}) {
    this.logger = createLogger({
      base: { component: 'dev-mcp-server' },
      level: options.logLevel || 'info'
    });

    // Handle backward compatibility: target → context
    let defaultContext = options.context;
    if (!defaultContext && options.target) {
      this.logger.warn({
        deprecation: 'target parameter',
        replacement: 'context parameter',
        removal: 'Sprint 357',
      }, 'DEPRECATION WARNING: options.target is deprecated. Use options.context instead.');
      defaultContext = options.target;
    }

    // Sprint 366: Store default context for runtime fallback
    this.defaultContext = defaultContext || 'local';

    // Initialize MCP server
    this.server = new Server(
      {
        name: 'brat-dev-mcp',
        version: '1.0.0',
      },
      {
        capabilities: {
          tools: {},
        },
      }
    );

    // Find repository root for context resolution
    const repoRoot = findRootDir();

    // Initialize components
    this.targetManager = new TargetConnectionManager(repoRoot, defaultContext, this.logger);
    this.toolRouter = new ToolRouter(this.targetManager, this.logger);
    this.auditLogger = new AuditLogger(options.auditLogPath, this.logger);

    // Register tools
    this.registerTools();

    // Register MCP handlers
    this.registerHandlers();

    this.logger.info({
      defaultContext,
      logLevel: options.logLevel,
      repoRoot,
    }, 'Dev MCP server initialized');
  }

  /**
   * Register development tools
   */
  private registerTools(): void {
    // Register config tools
    for (const tool of configTools) {
      this.toolRouter.registerTool(tool);
    }

    // Register persistence tools
    for (const tool of persistenceTools) {
      this.toolRouter.registerTool(tool);
    }

    // Register fleet tools
    for (const tool of fleetTools) {
      this.toolRouter.registerTool(tool);
    }

    // Register agent-dev tools (Sprint 358)
    for (const tool of agentDevTools) {
      this.toolRouter.registerTool(tool);
    }

    // Register messaging tools (Sprint 39)
    for (const tool of messagingTools) {
      this.toolRouter.registerTool(tool);
    }

    // Register external MCP import tool (Sprint 72)
    for (const tool of mcpImportTools) {
      this.toolRouter.registerTool(tool);
    }

    // Register tool workbench tools (Sprint 75): tools.catalog, tools.compare, tools.inspect, tools.explain
    for (const tool of toolWorkbenchTools) {
      this.toolRouter.registerTool(tool);
    }

    const totalTools = configTools.length + persistenceTools.length + fleetTools.length + agentDevTools.length +
      messagingTools.length + mcpImportTools.length + toolWorkbenchTools.length;
    this.logger.info({
      config: configTools.length,
      persistence: persistenceTools.length,
      fleet: fleetTools.length,
      agentDev: agentDevTools.length,
      messaging: messagingTools.length,
      mcpImport: mcpImportTools.length,
      toolWorkbench: toolWorkbenchTools.length,
      total: totalTools,
    }, 'Registered dev tools');
  }

  /**
   * Register MCP protocol handlers
   */
  private registerHandlers(): void {
    // Handle tools/list
    this.server.setRequestHandler('tools/list', async () => {
      const tools = this.toolRouter.listTools();
      this.logger.debug({ count: tools.length }, 'Listed tools');
      return { tools };
    });

    // Handle tools/call
    this.server.setRequestHandler('tools/call', async (request) => {
      const startTime = Date.now();
      const { name, arguments: args = {} } = request.params;

      this.logger.info({ tool: name, args }, 'Tool called');

      try {
        // Sprint 366: Runtime context switching
        // Extract context from args (runtime override) or use default
        const contextName = (args as any).context || this.defaultContext;

        this.logger.debug({ tool: name, context: contextName }, 'Extracted context from args');

        // Sprint 366: Validate context exists (early fail with clear error)
        const contextExists = await this.targetManager.validateContext(contextName);
        if (!contextExists) {
          throw new Error(
            `Unknown execution context: '${contextName}'. ` +
            `Run 'brat context list' to see available contexts.`
          );
        }

        // Get active connection (uses cache if available)
        const connection = await this.targetManager.getActiveConnection(contextName);

        // Sprint 366: Remove 'context' and deprecated 'target' from args before passing to tool
        const { context, target, ...toolArgs } = args as any;

        this.logger.debug({ removedFields: { context, target } }, 'Sanitized args before tool call');

        // Call tool with sanitized args
        const result = await this.toolRouter.callTool(name, toolArgs, connection);

        // Log success
        const durationMs = Date.now() - startTime;

        // Sprint 358: Enhanced audit logging for agent-dev tools
        // Sprint 366: Add context field
        const auditEntry: any = {
          tool: name,
          args: toolArgs,  // Sprint 366: Use sanitized args (context/target removed)
          context: contextName,  // Sprint 366: Add execution context
          target: connection.name,  // Keep for backward compatibility
          durationMs,
          success: true,
        };

        // Add enhanced fields for agent_dev.* tools
        if (name.startsWith('agent_dev.')) {
          auditEntry.contextName = (args as any).name;
          auditEntry.operation = name.split('.')[1]; // provision, start, stop, destroy

          // Define resources affected by operation
          const resourceMap: Record<string, string[]> = {
            'provision': ['ephemeral-context', 'env-directory', 'database-seed'],
            'start': ['docker-containers', 'postgresql', 'nats'],
            'stop': ['docker-containers'],
            'destroy': ['docker-containers', 'docker-volumes', 'postgresql-database', 'env-directory', 'ephemeral-context'],
          };
          auditEntry.resources = resourceMap[auditEntry.operation] || [];
        }

        await this.auditLogger.logToolCall(auditEntry);

        this.logger.info({ tool: name, durationMs }, 'Tool succeeded');

        return result;
      } catch (error: any) {
        // Log failure
        const durationMs = Date.now() - startTime;

        // Sprint 358: Enhanced audit logging for agent-dev tools
        // Sprint 366: Add context field
        const auditEntry: any = {
          tool: name,
          args: args as any,  // Keep original args in error logs for debugging
          context: (args as any).context || this.defaultContext,  // Sprint 366: Add execution context
          target: 'unknown',
          durationMs,
          success: false,
          error: error.message,
        };

        // Add enhanced fields for agent_dev.* tools
        if (name.startsWith('agent_dev.')) {
          auditEntry.contextName = (args as any).name;
          auditEntry.operation = name.split('.')[1];
        }

        await this.auditLogger.logToolCall(auditEntry);

        this.logger.error({ tool: name, error: error.message }, 'Tool failed');

        // Return error as content block
        return {
          content: [
            {
              type: 'text' as const,
              text: `Error: ${error.message}`,
            },
          ],
          isError: true,
        };
      }
    });
  }

  /**
   * Start the MCP server
   */
  async start(): Promise<void> {
    this.logger.info('Starting Dev MCP server...');

    // Create stdio transport
    this.transport = new StdioServerTransport();

    // Connect server to transport
    await this.server.connect(this.transport);

    this.logger.info('Dev MCP server started on stdio');
  }

  /**
   * Shutdown the MCP server
   */
  async shutdown(): Promise<void> {
    this.logger.info('Shutting down Dev MCP server...');

    // Disconnect target connections
    await this.targetManager.disconnectAll();

    // Close transport
    if (this.transport) {
      await this.transport.close();
    }

    // Close audit log
    await this.auditLogger.close();

    this.logger.info('Dev MCP server shut down');
  }

  /**
   * Get tool router (for tool registration)
   */
  getToolRouter(): ToolRouter {
    return this.toolRouter;
  }
}
