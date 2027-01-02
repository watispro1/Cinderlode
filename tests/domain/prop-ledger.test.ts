import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { splitFee } from '../../src/domain/currency.js';
import { EconError } from '../../src/domain/errors.js';
import { SqliteLedgerStore, accountIds } from '../../src/storage/sqlite-store.js';

describe('property-based conservation invariants (10,000 trials)', () => {
  it('splitFee conserves net + fee === amount across 10,000 trials up to i64.MAX', () => {
    const maxI64 = (1n << 63n) - 1n;
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: maxI64 }),
        fc.integer({ min: 0, max: 10_000 }),
        (amount, feeBps) => {
          const { netMinor, feeMinor } = splitFee(amount, feeBps);
          return (
            feeMinor >= 0n &&
            netMinor >= 0n &&
            feeMinor <= amount &&
            netMinor + feeMinor === amount
          );
        },
      ),
      { numRuns: 10_000, seed: 42 },
    );
  });

  it('10,000 randomized multi-account SQLite operations conserve total supply with zero negative balances', () => {
    const store = SqliteLedgerStore.open(':memory:');
    const now = Date.UTC(2026, 11, 30, 12, 0, 0);
    const users = ['alice', 'bob', 'charlie'] as const;
    for (const u of users) {
      store.ensureUserAccounts('g:prop', u, now);
    }
    const alice = accountIds('g:prop', 'alice');
    const bob = accountIds('g:prop', 'bob');
    const charlie = accountIds('g:prop', 'charlie');
    const wallets = [alice.shdWallet, bob.shdWallet, charlie.shdWallet] as const;

    let seq = 0;
    try {
      fc.assert(
        fc.property(
          fc.integer({ min: 0, max: 5 }), // op
          fc.bigInt({ min: 1n, max: 500_000n }), // amount
          fc.integer({ min: 0, max: 10_000 }), // feeBps
          fc.integer({ min: 0, max: 2 }), // fromIdx
          fc.integer({ min: 0, max: 2 }), // toIdx
          (op, amount, feeBps, fromIdx, toIdx) => {
            seq += 1;
            const fromAcct = wallets[fromIdx]!;
            const toAcct = wallets[toIdx]!;
            const idem = `prop-${seq}`;

            try {
              if (op === 0) {
                store.mintAtomic({
                  guildId: 'g:prop',
                  toAccountId: toAcct,
                  currency: 'SHD',
                  amountMinor: amount,
                  reasonCode: 'prop_mint',
                  actorUserId: null,
                  idempotencyKey: idem,
                  nowMs: now,
                });
              } else if (op === 1 || op === 2) {
                store.transferAtomic({
                  guildId: 'g:prop',
                  fromAccountId: fromAcct,
                  toAccountId: toAcct,
                  currency: 'SHD',
                  amountMinor: amount,
                  feeBps,
                  actorUserId: null,
                  idempotencyKey: idem,
                  nowMs: now,
                });
              } else if (op === 3) {
                store.burnAtomic({
                  guildId: 'g:prop',
                  fromAccountId: fromAcct,
                  currency: 'SHD',
                  amountMinor: amount,
                  reasonCode: 'prop_burn',
                  actorUserId: null,
                  idempotencyKey: idem,
                  nowMs: now,
                });
              } else if (op === 4) {
                // Replay previous idempotency key (must be a no-op)
                const prev = Math.max(1, seq - 1);
                store.transferAtomic({
                  guildId: 'g:prop',
                  fromAccountId: fromAcct,
                  toAccountId: toAcct,
                  currency: 'SHD',
                  amountMinor: amount,
                  feeBps,
                  actorUserId: null,
                  idempotencyKey: `prop-${prev}`,
                  nowMs: now,
                });
              } else {
                store.setFrozen(fromAcct, seq % 2 === 0, now);
              }
            } catch (err) {
              const isExpectedSelfTransfer =
                err instanceof EconError && err.code === 'InvalidInput' && fromAcct === toAcct;
              if (
                !isExpectedSelfTransfer &&
                (!(err instanceof EconError) ||
                  (err.code !== 'InsufficientFunds' && err.code !== 'AccountFrozen'))
              ) {
                throw err;
              }
            }

            const a = store.balance(alice.shdWallet);
            const b = store.balance(bob.shdWallet);
            const c = store.balance(charlie.shdWallet);
            const sink = store.balance(alice.shdSink);
            const mint = store.balance(alice.shdMint);
            const drift = seq % 500 === 0 ? store.auditSupply('g:prop', 'SHD') : 0n;

            return (
              a >= 0n &&
              b >= 0n &&
              c >= 0n &&
              sink >= 0n &&
              mint <= 0n &&
              drift === 0n &&
              a + b + c + sink + mint === 0n
            );
          },
        ),
        { numRuns: 10_000, seed: 1337 },
      );
      const report = store.auditGuild('g:prop');
      expect(report.healthy).toBe(true);
      expect(report.shd.accountBalanceDrift).toBe(0n);
      expect(report.shd.ledgerDrift).toBe(0n);
      expect(report.shd.unbalancedTransactions).toBe(0);
      expect(report.shd.accountLedgerMismatches).toBe(0);
    } finally {
      store.close();
    }
  }, 30_000);

  it('conserves SHD and BLN supply across randomized mining, smelting, and vault upgrades', () => {
    const store = SqliteLedgerStore.open(':memory:');
    let now = Date.UTC(2027, 0, 1, 12, 0, 0);
    const ores = ['ore_copper', 'ore_silver', 'ore_gold', 'ore_bullion'] as const;
    let seq = 0;

    try {
      fc.assert(
        fc.property(
          fc.integer({ min: 0, max: 3 }), // op: 0=mine, 1=smelt, 2=upgradeVault, 3=advanceTime
          fc.integer({ min: 1, max: 3 }), // depth
          fc.integer({ min: 0, max: 99 }), // roll
          fc.integer({ min: 0, max: 3 }), // oreIdx
          (op, depth, roll, oreIdx) => {
            seq += 1;
            const idem = `prop-loop-${seq}`;
            try {
              if (op === 0) {
                store.mineAtomic('g:loop', 'alice', depth as 1 | 2 | 3, idem, now, roll);
              } else if (op === 1) {
                store.smeltAtomic('g:loop', 'alice', ores[oreIdx]!, 'all', idem, now);
              } else if (op === 2) {
                store.upgradeVaultAtomic('g:loop', 'alice', idem, now);
              } else {
                now += 15 * 60_000; // +15m regen/cooling
              }
            } catch (err) {
              if (
                !(err instanceof EconError) ||
                ![
                  'InsufficientStamina',
                  'Overheated',
                  'InsufficientOre',
                  'InsufficientFunds',
                  'MaxVaultTier',
                ].includes(err.code)
              ) {
                throw err;
              }
            }
            return true;
          },
        ),
        { numRuns: 1_500, seed: 2027 },
      );

      const report = store.auditGuild('g:loop');
      expect(report.healthy).toBe(true);
      expect(report.shd.accountBalanceDrift).toBe(0n);
      expect(report.shd.ledgerDrift).toBe(0n);
      expect(report.shd.unbalancedTransactions).toBe(0);
      expect(report.shd.accountLedgerMismatches).toBe(0);
      expect(report.bln.accountBalanceDrift).toBe(0n);
      expect(report.bln.ledgerDrift).toBe(0n);
      expect(report.bln.unbalancedTransactions).toBe(0);
      expect(report.bln.accountLedgerMismatches).toBe(0);
    } finally {
      store.close();
    }
  }, 30_000);
});
