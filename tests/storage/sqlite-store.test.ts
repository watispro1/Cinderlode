import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { EconError } from '../../src/domain/errors.js';
import { migrateSqlite } from '../../src/storage/migrations.js';
import {
  SqliteLedgerStore,
  accountIds,
  startIdempotencyPruneLoop,
} from '../../src/storage/sqlite-store.js';

const tempDirs: string[] = [];

function makeTempDbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cinderlode-db-'));
  tempDirs.push(dir);
  return path.join(dir, 'cinderlode.db');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('SqliteLedgerStore & migrations', () => {
  it('applies idempotent migrations, enables WAL mode, and creates all 10 schema tables', () => {
    const dbPath = makeTempDbPath();
    const db = new Database(dbPath);
    migrateSqlite(db);
    migrateSqlite(db); // idempotent second run

    const modeRow = db.pragma('journal_mode') as Array<{ journal_mode: string }>;
    expect(modeRow[0]?.journal_mode).toBe('wal');

    const expectedTables = [
      'schema_migrations',
      'accounts',
      'ledger_entries',
      'inventories',
      'market_orders',
      'jobs_and_streaks',
      'guilds',
      'syndicate_members',
      'guild_config',
      'audit_log',
      'idempotency_keys',
    ];
    for (const name of expectedTables) {
      const row = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(name);
      expect(row, `table ${name} should exist`).toBeTruthy();
    }
    db.close();
  });

  it('persists double-entry transfers across reopen and enforces currency, guild, frozen, and replay invariants', () => {
    const dbPath = makeTempDbPath();
    const store1 = SqliteLedgerStore.open(dbPath);
    const now = Date.UTC(2026, 11, 30, 12, 0, 0);

    const g1 = accountIds('g:1', 'alice');
    const g1Bob = accountIds('g:1', 'bob');
    const g2Carol = accountIds('g:2', 'carol');

    store1.ensureUserAccounts('g:1', 'alice', now);
    store1.ensureUserAccounts('g:1', 'bob', now);
    store1.ensureUserAccounts('g:2', 'carol', now);

    store1.mintAtomic({
      guildId: 'g:1',
      toAccountId: g1.shdWallet,
      currency: 'SHD',
      amountMinor: 100_000n,
      reasonCode: 'seed',
      actorUserId: 'alice',
      idempotencyKey: 'mint-1',
      nowMs: now,
    });

    const split = store1.transferAtomic({
      guildId: 'g:1',
      fromAccountId: g1.shdWallet,
      toAccountId: g1Bob.shdWallet,
      currency: 'SHD',
      amountMinor: 20_000n,
      feeBps: 250,
      actorUserId: 'alice',
      idempotencyKey: 'xfer-1',
      nowMs: now,
    });
    expect(split).toEqual({ netMinor: 19_500n, feeMinor: 500n });

    // Replay same idempotencyKey must be a no-op
    store1.transferAtomic({
      guildId: 'g:1',
      fromAccountId: g1.shdWallet,
      toAccountId: g1Bob.shdWallet,
      currency: 'SHD',
      amountMinor: 20_000n,
      feeBps: 250,
      actorUserId: 'alice',
      idempotencyKey: 'xfer-1',
      nowMs: now,
    });
    expect(store1.balance(g1.shdWallet)).toBe(80_000n);
    expect(store1.balance(g1Bob.shdWallet)).toBe(19_500n);
    expect(store1.balance(g1.shdSink)).toBe(500n);

    // Currency mismatch (SHD leg to BLN wallet) rejected & rolled back
    expect(() =>
      store1.transferAtomic({
        guildId: 'g:1',
        fromAccountId: g1.shdWallet,
        toAccountId: g1.blnWallet,
        currency: 'SHD',
        amountMinor: 1_000n,
        feeBps: 0,
        actorUserId: 'alice',
        idempotencyKey: 'xfer-cur-mis',
        nowMs: now,
      }),
    ).toThrowError(EconError);

    // Cross-guild transfer rejected & rolled back
    expect(() =>
      store1.transferAtomic({
        guildId: 'g:1',
        fromAccountId: g1.shdWallet,
        toAccountId: g2Carol.shdWallet,
        currency: 'SHD',
        amountMinor: 1_000n,
        feeBps: 0,
        actorUserId: 'alice',
        idempotencyKey: 'xfer-guild-mis',
        nowMs: now,
      }),
    ).toThrowError(EconError);

    // Frozen account rejected & rolled back
    store1.setFrozen(g1Bob.shdWallet, true, now);
    expect(() =>
      store1.transferAtomic({
        guildId: 'g:1',
        fromAccountId: g1.shdWallet,
        toAccountId: g1Bob.shdWallet,
        currency: 'SHD',
        amountMinor: 1_000n,
        feeBps: 0,
        actorUserId: 'alice',
        idempotencyKey: 'xfer-frozen',
        nowMs: now,
      }),
    ).toThrowError(EconError);
    store1.setFrozen(g1Bob.shdWallet, false, now);

    expect(store1.auditSupply('g:1', 'SHD')).toBe(0n);
    expect(store1.auditSupply('g:1', 'BLN')).toBe(0n);
    store1.close();

    // Reopen from disk and confirm persistence
    const store2 = SqliteLedgerStore.open(dbPath);
    expect(store2.balance(g1.shdWallet)).toBe(80_000n);
    expect(store2.balance(g1Bob.shdWallet)).toBe(19_500n);
    expect(store2.balance(g1.shdSink)).toBe(500n);
    expect(store2.auditSupply('g:1', 'SHD')).toBe(0n);
    store2.close();
  });

  it('handles deposit/withdraw vault caps, daily claims, mining inventory, and cached responses', () => {
    const store = SqliteLedgerStore.open(':memory:');
    const now = Date.UTC(2026, 11, 30, 12, 0, 0);
    const ids = accountIds('g:1', 'alice');

    const daily = store.claimDailyAtomic('g:1', 'alice', 'daily-1', now);
    expect(daily.newStreak).toBe(1);
    expect(daily.rewardMinor).toBe(10_000n);
    expect(store.balance(ids.shdWallet)).toBe(10_000n);

    // Mine at depth 1
    const mined = store.mineAtomic('g:1', 'alice', 1, 'mine-1', now, 0);
    expect(mined.oreCode).toBe('ore_copper');
    expect(store.getInventory('g:1', 'alice')).toEqual([
      { itemCode: 'ore_copper', quantity: 2n },
    ]);

    // Deposit all into tier-1 bank vault (cap 50,000 flecks)
    const dep = store.depositAtomic('g:1', 'alice', 'all', 'dep-1', now);
    expect(dep.movedMinor).toBe(10_000n + mined.shardYieldMinor);
    expect(store.balance(ids.shdWallet)).toBe(0n);
    expect(store.balance(ids.shdBank)).toBe(dep.movedMinor);

    // Withdraw 5,000 flecks back to wallet
    const wd = store.withdrawAtomic('g:1', 'alice', 5_000n, 'wd-1', now);
    expect(wd.movedMinor).toBe(5_000n);
    expect(store.balance(ids.shdWallet)).toBe(5_000n);

    // Cached webhook response round-trip (guild-scoped & expiry-checked)
    store.saveCachedResponse('ix-1', 'g:1', 'daily', '{"type":4}', now);
    expect(store.getCachedResponse('ix-1', 'g:1', now)).toBe('{"type":4}');
    expect(store.getCachedResponse('ix-1', 'g:2', now)).toBeNull(); // cross-guild isolation
    expect(store.getCachedResponse('ix-1', 'g:1', now + 86_400_001)).toBeNull(); // expired
    expect(store.getCachedResponse('ix-missing', 'g:1', now)).toBeNull();

    expect(store.auditSupply('g:1', 'SHD')).toBe(0n);
    store.close();
  });

  it('validates guild, currency, and frozen status before checking balance on transfer/deposit/withdraw', () => {
    const store = SqliteLedgerStore.open(':memory:');
    const now = Date.UTC(2026, 11, 30, 12, 0, 0);
    const g1Alice = store.ensureUserAccounts('g:1', 'alice', now);
    const g1Bob = store.ensureUserAccounts('g:1', 'bob', now);
    const g2Carol = store.ensureUserAccounts('g:2', 'carol', now);

    // Foreign-guild fromAccountId with 0 balance must fail GuildMismatch, NOT InsufficientFunds
    expect(() =>
      store.transferAtomic({
        guildId: 'g:1',
        fromAccountId: g2Carol.shdWallet,
        toAccountId: g1Bob.shdWallet,
        currency: 'SHD',
        amountMinor: 1_000n,
        feeBps: 0,
        actorUserId: 'carol',
        idempotencyKey: 'tx-foreign-from',
        nowMs: now,
      }),
    ).toThrowError(expect.objectContaining({ code: 'GuildMismatch' }));

    // Wrong-currency fromAccountId with 0 balance must fail CurrencyMismatch, NOT InsufficientFunds
    expect(() =>
      store.transferAtomic({
        guildId: 'g:1',
        fromAccountId: g1Alice.blnWallet,
        toAccountId: g1Bob.shdWallet,
        currency: 'SHD',
        amountMinor: 1_000n,
        feeBps: 0,
        actorUserId: 'alice',
        idempotencyKey: 'tx-wrong-curr-from',
        nowMs: now,
      }),
    ).toThrowError(expect.objectContaining({ code: 'CurrencyMismatch' }));

    // Frozen empty wallet on deposit/withdraw must fail AccountFrozen, NOT InsufficientFunds
    store.setFrozen(g1Alice.shdWallet, true, now);
    expect(() => store.depositAtomic('g:1', 'alice', 'all', 'dep-frozen', now)).toThrowError(
      expect.objectContaining({ code: 'AccountFrozen' }),
    );
    store.setFrozen(g1Alice.shdBank, true, now);
    expect(() => store.withdrawAtomic('g:1', 'alice', 'all', 'wd-frozen', now)).toThrowError(
      expect.objectContaining({ code: 'AccountFrozen' }),
    );

    store.close();
  });

  it('rejects self-transfers and detects account-vs-ledger corruption in auditGuild', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cinderlode-audit-'));
    const dbPath = path.join(tmpDir, 'audit.db');
    const now = Date.UTC(2026, 11, 30, 12, 0, 0);

    try {
      const store = SqliteLedgerStore.open(dbPath);
      const alice = store.ensureUserAccounts('g:1', 'alice', now);
      store.mintAtomic({
        guildId: 'g:1',
        toAccountId: alice.shdWallet,
        currency: 'SHD',
        amountMinor: 5_000n,
        reasonCode: 'seed',
        actorUserId: 'alice',
        idempotencyKey: 'seed-1',
        nowMs: now,
      });

      // Self-transfer must be rejected at the store layer
      expect(() =>
        store.transferAtomic({
          guildId: 'g:1',
          fromAccountId: alice.shdWallet,
          toAccountId: alice.shdWallet,
          currency: 'SHD',
          amountMinor: 500n,
          feeBps: 100,
          minFeeMinor: 1n,
          actorUserId: 'alice',
          idempotencyKey: 'self-xfer',
          nowMs: now,
        }),
      ).toThrowError(expect.objectContaining({ code: 'InvalidInput' }));

      // Clean guild passes every audit check
      const clean = store.auditGuild('g:1');
      expect(clean.healthy).toBe(true);
      expect(clean.shd.accountBalanceDrift).toBe(0n);
      expect(clean.shd.ledgerDrift).toBe(0n);
      expect(clean.shd.unbalancedTransactions).toBe(0);
      expect(clean.shd.accountLedgerMismatches).toBe(0);
      expect(clean.shd.negativeNonMintAccounts).toBe(0);
      expect(clean.shd.invalidLedgerReferences).toBe(0);
      store.close();

      // Tamper directly with accounts.balance_minor while leaving ledger_entries untouched
      const rawDb = new Database(dbPath);
      rawDb
        .prepare('UPDATE accounts SET balance_minor = balance_minor + 999 WHERE account_id = ?')
        .run(alice.shdWallet);
      rawDb.close();

      // Reopen store (also exercises Migration 1 & 2 idempotency) and verify audit catches tamper
      const reopened = SqliteLedgerStore.open(dbPath);
      const tampered = reopened.auditGuild('g:1');
      expect(tampered.healthy).toBe(false);
      expect(tampered.shd.ledgerDrift).toBe(0n); // historical ledger still sums to 0
      expect(tampered.shd.accountBalanceDrift).toBe(999n); // account sum caught drift!
      expect(tampered.shd.accountLedgerMismatches).toBe(1); // account-vs-ledger caught mismatch!
      reopened.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('enforces append-only ledger triggers, prunes expired idempotency keys, backs up via VACUUM INTO, and conserves smelt + vault upgrade', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cinderlode-p1-'));
    const dbPath = path.join(tmpDir, 'live.db');
    const backupPath = path.join(tmpDir, 'backups', 'snapshot.db');
    const now = Date.UTC(2027, 0, 1, 12, 0, 0);

    try {
      const store = SqliteLedgerStore.open(dbPath);
      const alice = store.ensureUserAccounts('g:1', 'alice', now);

      // Seed wallet + mine ore (depth 3, roll 90 -> Oxblood Core -> BLN smelting!)
      store.mintAtomic({
        guildId: 'g:1',
        toAccountId: alice.shdWallet,
        currency: 'SHD',
        amountMinor: 200_000n, // 2,000.00 SHD
        reasonCode: 'seed',
        actorUserId: 'alice',
        idempotencyKey: 'p1-seed',
        nowMs: now,
      });

      const mined = store.mineAtomic('g:1', 'alice', 3, 'p1-mine-1', now, 90);
      expect(mined.oreCode).toBe('ore_oxblood_core');

      // Smelt Oxblood Core -> BLN (burns SHD fuel + 4% BLN fee, mints net BLN)
      const smelted = store.smeltAtomic('g:1', 'alice', 'ore_oxblood_core', 'all', 'p1-smelt-1', now);
      expect(smelted.outputCurrency).toBe('BLN');
      expect(smelted.netOutputMinor).toBe(48_000n);
      expect(smelted.feeMinor).toBe(2_000n);
      expect(smelted.remainingOre).toBe(0n);
      expect(store.balance(alice.blnWallet)).toBe(48_000n);
      expect(store.balance(alice.blnSink)).toBe(2_000n);

      // Upgrade vault from Tier 1 -> Tier 2 (burns 100,000 flecks = 1,000.00 SHD)
      const upgraded = store.upgradeVaultAtomic('g:1', 'alice', 'p1-vault-2', now);
      expect(upgraded.newTier).toBe(2);
      expect(upgraded.costMinor).toBe(100_000n);
      expect(upgraded.newCap).toBe(200_000n);

      // Both SHD and BLN remain 100% conserved across all checks
      expect(store.auditGuild('g:1').healthy).toBe(true);

      // Prune expired idempotency keys (leaves live keys intact)
      store.saveCachedResponse('old-key', 'g:1', 'daily', '{"type":4}', now - 100_000_000);
      store.saveCachedResponse('fresh-key', 'g:1', 'daily', '{"type":4}', now);
      expect(store.pruneExpiredIdempotencyKeys(now)).toBe(1);
      expect(store.getCachedResponse('fresh-key', 'g:1', now)).toBe('{"type":4}');

      // Online VACUUM INTO backup & restore verification
      store.backupTo(backupPath);
      const restored = SqliteLedgerStore.open(backupPath);
      expect(restored.balance(alice.blnWallet)).toBe(48_000n);
      expect(restored.auditGuild('g:1').healthy).toBe(true);
      restored.close();
      store.close();

      // Append-only triggers reject UPDATE and DELETE on ledger_entries
      const rawDb = new Database(dbPath);
      expect(() =>
        rawDb.prepare('UPDATE ledger_entries SET amount_minor = 1').run(),
      ).toThrowError(/append-only/);
      expect(() =>
        rawDb.prepare('DELETE FROM ledger_entries').run(),
      ).toThrowError(/append-only/);
      rawDb.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('refuses to backup over the live database path and enforces independent heat_updated_ms across mineAtomic + getUserSnapshot', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cinderlode-bak-safety-'));
    const dbPath = path.join(tmpDir, 'live.db');
    const t0 = Date.UTC(2027, 0, 2, 12, 0, 0);
    try {
      const store = SqliteLedgerStore.open(dbPath);
      expect(() => store.backupTo(dbPath)).toThrowError(/live database path/i);
      expect(fs.existsSync(dbPath)).toBe(true);

      // Reproduce review bug end-to-end against SQLite: 1 swing, wait 5m59s, spam swings
      const s1 = store.mineAtomic('g:1', 'alice', 1, 'heat-m-0', t0, 10);
      expect(s1.newHeat).toBe(15);

      const t1 = t0 + 359_000;
      const heats: number[] = [];
      for (let i = 0; i < 7; i++) {
        const res = store.mineAtomic('g:1', 'alice', 1, `heat-m-${i + 1}`, t1 + i, 10);
        heats.push(res.newHeat);
      }
      expect(heats).toEqual([15, 30, 45, 60, 75, 90, 100]);

      // Snapshot at t1 + 7ms reflects 100% heat while stamina kept its remainder
      const snap = store.getUserSnapshot('g:1', 'alice', t1 + 7);
      expect(snap.heat).toBe(100);

      // Next swing must throw Overheated
      expect(() => store.mineAtomic('g:1', 'alice', 1, 'heat-m-8', t1 + 7, 10)).toThrowError(
        expect.objectContaining({ code: 'Overheated' }),
      );
      store.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('prunes expired idempotency cache rows via startIdempotencyPruneLoop without touching ledger (P1 #7)', async () => {
    const store = SqliteLedgerStore.open(':memory:');
    const t0 = Date.UTC(2027, 0, 1, 0, 0, 0);
    const alice = store.ensureUserAccounts('g:prune', 'alice', t0);
    store.runIdempotentCommand('k-old', 'g:prune', 'daily', t0, () => {
      store.mintAtomic({
        guildId: 'g:prune',
        toAccountId: alice.shdWallet,
        currency: 'SHD',
        amountMinor: 10_000n,
        reasonCode: 'daily',
        actorUserId: 'alice',
        idempotencyKey: 'k-old',
        nowMs: t0,
      });
      return '{"ok":true}';
    });

    // Advance clock past 24h TTL
    const future = t0 + 25 * 3_600_000;
    const timer = startIdempotencyPruneLoop(store, 15, () => future);
    try {
      await new Promise((r) => setTimeout(r, 60));
      expect(store.getCachedResponse('k-old', 'g:prune', t0)).toBeNull();
      // Permanent ledger balance & audit remain untouched
      expect(store.balance(alice.shdWallet)).toBe(10_000n);
      expect(store.auditGuild('g:prune').healthy).toBe(true);
    } finally {
      clearInterval(timer);
      store.close();
    }
  });

  it('runs auditGuildAsync cleanly on file-backed SQLite databases (P1 #8)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cinderlode-async-audit-'));
    const dbPath = path.join(tmpDir, 'ledger.db');
    const now = Date.UTC(2027, 0, 1, 12, 0, 0);
    try {
      const store = SqliteLedgerStore.open(dbPath);
      store.claimDailyAtomic('g:async', 'alice', 'daily-1', now);
      const report = await store.auditGuildAsync('g:async');
      expect(report.healthy).toBe(true);
      expect(report.shd.accountBalanceDrift).toBe(0n);
      expect(report.shd.ledgerDrift).toBe(0n);
      expect(report.bln.accountBalanceDrift).toBe(0n);
      store.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
