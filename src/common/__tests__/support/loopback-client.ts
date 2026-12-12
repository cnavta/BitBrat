/**
 * supertest clients bound to 127.0.0.1, for tests that make HTTP requests to an Express app or a Bit.
 *
 * Why this exists: supertest's `request(app)` listens on the wildcard address, and on a developer machine that runs an
 * IDE proxy on loopback the OS can hand out a port the proxy already holds on 127.0.0.1, so a request reaches the
 * proxy ("Proxy key is missing or incorrect", "socket hang up"). Listening on 127.0.0.1 itself cannot collide.
 *
 * The server must be listening before supertest first looks at it: `server.address()` is still null right after
 * `listen()` (the host name is resolved asynchronously), and supertest then calls `listen(0)` itself, on the wildcard
 * address, which silently brings the problem back. So `loopbackClient` is async and resolves after 'listening'.
 *
 *   const res = await (await loopbackClient(app)).get('/path');
 *   afterEach(closeLoopbackServers);
 */
import * as http from 'http';
import request from 'supertest';

type RequestListener = Parameters<typeof http.createServer>[1];

/** One server per app, shared by every client of that app (the promise is stored, so concurrent callers share it). */
const servers = new Map<object, Promise<http.Server>>();

export async function loopbackClient(app: RequestListener): Promise<ReturnType<typeof request>> {
  let pending = servers.get(app as object);
  if (!pending) {
    pending = new Promise<http.Server>((resolve, reject) => {
      const server = http.createServer(app);
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve(server));
    });
    servers.set(app as object, pending);
  }
  return request(await pending);
}

/** Closes the server of one app, or of every app when none is given. */
export async function closeLoopbackServers(app?: RequestListener): Promise<void> {
  const pending = app === undefined ? [...servers.values()] : [servers.get(app as object)].filter((p): p is Promise<http.Server> => p !== undefined);
  if (app === undefined) servers.clear();
  else servers.delete(app as object);
  await Promise.all(
    pending.map(async (p) => {
      const server = await p.catch(() => undefined);
      if (!server) return;
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }),
  );
}
