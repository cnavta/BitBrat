import pino from 'pino';

/** Where a logger writes. Stdout is the default for every brat command. */
export type LogDestination = 'stdout' | 'stderr';

export interface LoggerOptions {
  level?: string;
  pretty?: boolean;
  base?: Record<string, any>;
  /** Overrides the process-wide default set with setDefaultLogDestination(). */
  destination?: LogDestination;
}

let defaultDestination: LogDestination = 'stdout';

/**
 * Set where loggers created from now on write.
 *
 * A command whose stdout carries a protocol (the dev MCP server speaks JSON-RPC
 * on stdout) calls this with 'stderr' before it creates its first logger.
 * Loggers that already exist keep the destination they were created with.
 */
export function setDefaultLogDestination(destination: LogDestination): void {
  defaultDestination = destination;
}

export function getDefaultLogDestination(): LogDestination {
  return defaultDestination;
}

export function createLogger(opts: LoggerOptions = {}) {
  const level = opts.level || process.env.LOG_LEVEL || 'info';
  const pretty = opts.pretty ?? (process.env.NODE_ENV !== 'production');
  const base = opts.base || {};
  const toStderr = (opts.destination ?? defaultDestination) === 'stderr';
  if (pretty) {
    try {
      // Prefer pretty transport in dev if available
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      require('pino-pretty');
      // pino automatically resolves the target by name
      const options = toStderr ? { colorize: true, destination: 2 } : { colorize: true };
      // @ts-ignore
      return pino({ level, base, transport: { target: 'pino-pretty', options } });
    } catch {
      // pino-pretty is not installed: fall through to plain JSON lines
    }
  }
  if (toStderr) {
    // Synchronous so that the last lines are not lost when the process exits.
    return pino({ level, base }, pino.destination({ dest: 2, sync: true }));
  }
  return pino({ level, base });
}

export type Logger = ReturnType<typeof createLogger>;
