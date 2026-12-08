/**
 * Sprint 74 (BL-011): a gateway that cannot be reached must reject connect(), with a real socket
 * and no 'error' listener on the client. That is how every caller uses the client (dev MCP
 * message.send and mcp.import, brat tool import).
 *
 * Before the fix the client emitted 'error' with no listener from inside the socket's error
 * handler: an uncaught exception in a plain node process (the dev MCP server ended), and
 * connect() never settled.
 */
import * as net from 'net';
import type { AddressInfo } from 'net';
import { ApiGatewayClient } from '../api-gateway-client';

const quiet: any = { debug() {}, info() {}, warn() {}, error() {}, child() { return quiet; } };

/** A port nothing listens on: bind one, read its number, close it. */
async function closedPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe('ApiGatewayClient: connection failure on a real socket', () => {
  it('rejects connect() when nothing listens, without an error listener', async () => {
    const client = new ApiGatewayClient({ gatewayUrl: `ws://127.0.0.1:${await closedPort()}`, logger: quiet });

    await expect(client.connect()).rejects.toThrow(/ECONNREFUSED/);
    expect(client.isClientConnected()).toBe(false);
  });

  it('still emits the error to a listener, and rejects', async () => {
    const client = new ApiGatewayClient({ gatewayUrl: `ws://127.0.0.1:${await closedPort()}`, logger: quiet });
    const seen: Error[] = [];
    client.on('error', (err: Error) => seen.push(err));

    await expect(client.connect()).rejects.toThrow(/ECONNREFUSED/);
    expect(seen).toHaveLength(1);
    expect(seen[0].message).toMatch(/ECONNREFUSED/);
  });

  it('can connect again after a failure', async () => {
    const client = new ApiGatewayClient({ gatewayUrl: `ws://127.0.0.1:${await closedPort()}`, logger: quiet });

    await expect(client.connect()).rejects.toThrow(/ECONNREFUSED/);
    // Not "Connection already in progress": the failed attempt was cleaned up.
    await expect(client.connect()).rejects.toThrow(/ECONNREFUSED/);
  });
});
