/**
 * Sprint 74 (BL-003): a minimal Bit run as a real child process by __tests__/base-server-shutdown.test.ts.
 *
 * Usage: node -r ts-node/register/transpile-only shutdown-bit-child.ts [hang]
 * Prints "LISTENING <port>" once the HTTP server is up. With "hang", a shutdown hook never resolves,
 * so only the BIT_SHUTDOWN_TIMEOUT_MS deadline can end the process.
 */
import { Bit } from '../base-server';

class ChildBit extends Bit {
  port(): number {
    return ((this as any).bitHttpServer.address() as { port: number }).port;
  }
}

async function main(): Promise<void> {
  const bit = new ChildBit({ serviceName: 'shutdown-child' });
  if (process.argv.includes('hang')) {
    bit.onShutdown(() => new Promise<void>(() => { /* never resolves */ }));
  }
  await bit.start(0, '127.0.0.1');
  process.stdout.write(`LISTENING ${bit.port()}\n`);
}

main().catch((e) => {
  process.stderr.write(`child failed: ${e?.stack || e}\n`);
  process.exit(70);
});
