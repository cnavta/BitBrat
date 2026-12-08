/**
 * The logger tool-orchestrator modules receive: the platform logger
 * (src/common/logging.ts), which takes the message first and the context second.
 *
 *   logger.info('tool_registry.tool_registered', { toolId });
 *
 * Sprint 74 (BL-008): five modules were typed with pino's Logger and called
 * `logger.info({ toolId }, 'tool_registry.tool_registered')`. The platform logger
 * then printed the object as `msg` and spread the event name into numbered
 * character keys ("0": "t", "1": "o", …). With this type the compiler rejects
 * an object in the message position.
 */
export interface ModuleLogger {
  debug: (msg: string, context?: Record<string, unknown>) => void;
  info: (msg: string, context?: Record<string, unknown>) => void;
  warn: (msg: string, context?: Record<string, unknown>) => void;
  error: (msg: string, context?: Record<string, unknown>) => void;
}
