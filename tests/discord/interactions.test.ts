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

  it('handles DB errors gracefully without unhandled promise rejections', async () => {
    const store = SqliteLedgerStore.open(':memory:');
    const server = createCoreServer(store);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));

    // Close DB while server is running to simulate storage failure
    store.close();

    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    const health = await fetch(`${base}/healthz`);
    expect(health.status).toBe(503);

    const daily = await fetch(`${base}/interactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'ix-db-err',
        type: 2,
        guild_id: 'g1',
        member: { user: { id: 'alice' }, permissions: '0' },
        data: { name: 'daily', type: 1 },
      }),
    });
    expect(daily.status).toBe(200);
    const body = (await daily.json()) as { data?: { embeds?: Array<{ title?: string }> } };
    expect(body.data?.embeds?.[0]?.title).toContain('Error');
  });

  it('acknowledges /audit-supply immediately with deferred type 5 and delivers structured audit via follow-up', async () => {
    const store = SqliteLedgerStore.open(':memory:');
    const followups: Array<{ appId: string; token: string; body: unknown }> = [];
    let resolveFollowup!: () => void;
    const followupDone = new Promise<void>((r) => {
      resolveFollowup = r;
    });

    const server = createCoreServer(store, {
      followupSender: async (appId, token, response) => {
        followups.push({ appId, token, body: response });
        resolveFollowup();
      },
    });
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
    const res = await fetch(`http://127.0.0.1:${port}/interactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'ix-audit-deferred',
        application_id: 'app-123',
        token: 'tok-abc',
        type: 2,
        guild_id: 'g1',
        member: { user: { id: 'admin1' }, permissions: '32' },
        data: { name: 'audit-supply', type: 1 },
      }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ type: 5, data: { flags: 64 } });

    await followupDone;
    expect(followups).toHaveLength(1);
    expect(followups[0]!.appId).toBe('app-123');
    expect(followups[0]!.token).toBe('tok-abc');
    const resp = followups[0]!.body as {
      data?: { embeds?: Array<{ title?: string; fields?: Array<{ value: string }> }> };
    };
    expect(resp.data?.embeds?.[0]?.title).toBe('Supply Audit — Conserved');
    expect(resp.data?.embeds?.[0]?.fields?.[0]?.value).toContain('Account drift: **0.00 SHD**');
  });
});
