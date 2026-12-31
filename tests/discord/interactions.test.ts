import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createCoreServer } from '../../src/server.js';
import { SqliteLedgerStore } from '../../src/storage/sqlite-store.js';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

describe('Cinderlode Core loopback HTTP server', () => {
  it('serves GET /healthz, POST /interactions PING, and rejects disallowed methods/paths', async () => {
    const store = SqliteLedgerStore.open(':memory:');
    const server = createCoreServer(store);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          server.close(() => {
            store.close();
            resolve();
          });
        }),
    );

    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    const health = await fetch(`${base}/healthz`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: 'ok' });

    const ping = await fetch(`${base}/interactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 1 }),
    });
    expect(ping.status).toBe(200);
    expect(await ping.json()).toEqual({ type: 1 });

    const badMethod = await fetch(`${base}/interactions`, { method: 'GET' });
    expect(badMethod.status).toBe(405);

    const notFound = await fetch(`${base}/unknown`);
    expect(notFound.status).toBe(404);
  });
});
