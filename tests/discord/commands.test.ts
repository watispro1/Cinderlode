import { InteractionResponseType, MessageFlags } from 'discord-api-types/v10';
import { describe, expect, it, vi } from 'vitest';
import { type CommandContext, dispatchCommand } from '../../src/discord/commands.js';
import { COLORS } from '../../src/discord/embeds.js';
import { SqliteLedgerStore, accountIds } from '../../src/storage/sqlite-store.js';

function makeCtx(
  interactionId: string,
  commandName: string,
  opts: Record<string, string | number | boolean> = {},
  overrides: { guildId?: string; userId?: string; permissions?: string } = {},
): CommandContext {
  return {
    interactionId,
    guildId: overrides.guildId ?? 'g1',
    userId: overrides.userId ?? 'alice',
    permissions: overrides.permissions ?? '0',
    commandName,
    options: new Map(Object.entries(opts)),
  };
}

describe('Cinderlode playable-loop slash commands & idempotency', () => {
  it('handles /daily, /mine, /deposit, /withdraw, /transfer, /balance, and /audit-supply with replay idempotency', () => {
    const store = SqliteLedgerStore.open(':memory:');
    const now = Date.UTC(2026, 11, 30, 12, 0, 0);
    const rngFn = () => 0; // deterministic copper ore roll
    const aliceIds = accountIds('g1', 'alice');
    const bobIds = accountIds('g1', 'bob');

    try {
      // 1. /daily + exact replay (same interactionId)
      const daily1 = dispatchCommand(makeCtx('ix-daily-1', 'daily'), store, now, rngFn);
      const daily1Json = JSON.parse(daily1);
      expect(daily1Json.type).toBe(InteractionResponseType.ChannelMessageWithSource);
      expect(daily1Json.data.flags).toBe(MessageFlags.Ephemeral);
      expect(daily1Json.data.embeds[0].color).toBe(COLORS.copper);
      expect(store.balance(aliceIds.shdWallet)).toBe(10_000n);

      const dailyReplay = dispatchCommand(makeCtx('ix-daily-1', 'daily'), store, now, rngFn);
      expect(dailyReplay).toBe(daily1);
      expect(store.balance(aliceIds.shdWallet)).toBe(10_000n); // zero double-mint

      // Second /daily with NEW interactionId within 24h fails with Oxblood embed
      const dailyDup = dispatchCommand(makeCtx('ix-daily-2', 'daily'), store, now, rngFn);
      expect(JSON.parse(dailyDup).data.embeds[0].color).toBe(COLORS.oxblood);

      // 2. /mine depth 1 + duplicate replay
      const mine1 = dispatchCommand(makeCtx('ix-mine-1', 'mine', { depth: 1 }), store, now, rngFn);
      const balAfterMine = store.balance(aliceIds.shdWallet);
      expect(balAfterMine).toBeGreaterThan(10_000n);

      const mineReplay = dispatchCommand(
        makeCtx('ix-mine-1', 'mine', { depth: 1 }),
        store,
        now,
        rngFn,
      );
      expect(mineReplay).toBe(mine1);
      expect(store.balance(aliceIds.shdWallet)).toBe(balAfterMine);

      // 3. /deposit all + /withdraw 25.00
      dispatchCommand(makeCtx('ix-dep-1', 'deposit', { amount: 'all' }), store, now, rngFn);
      expect(store.balance(aliceIds.shdWallet)).toBe(0n);
      expect(store.balance(aliceIds.shdBank)).toBe(balAfterMine);

      dispatchCommand(makeCtx('ix-wd-1', 'withdraw', { amount: '25.00' }), store, now, rngFn);
      expect(store.balance(aliceIds.shdWallet)).toBe(2_500n);

      // 4. /transfer 10.00 SHD to bob (1% fee = 0.10 SHD burned to sink, 9.90 SHD to bob) + replay
      const xfer = dispatchCommand(
        makeCtx('ix-xfer-1', 'transfer', { user: 'bob', currency: 'SHD', amount: '10.00' }),
        store,
        now,
        rngFn,
      );
      const xferJson = JSON.parse(xfer);
      expect(xferJson.data.flags).toBeUndefined(); // public receipt
      expect(store.balance(bobIds.shdWallet)).toBe(990n); // 9.90 SHD net
      expect(store.balance(aliceIds.shdSink)).toBe(10n); // 0.10 SHD burned
      expect(store.balance(aliceIds.shdWallet)).toBe(1_500n); // 25.00 - 10.00

      const xferReplay = dispatchCommand(
        makeCtx('ix-xfer-1', 'transfer', { user: 'bob', currency: 'SHD', amount: '10.00' }),
        store,
        now,
        rngFn,
      );
      expect(xferReplay).toBe(xfer);
      expect(store.balance(bobIds.shdWallet)).toBe(990n);

      // Tiny transfer (0.50 SHD) burns minimum 0.01 SHD (1 fleck) and delivers 0.49 SHD
      const xferTiny = dispatchCommand(
        makeCtx('ix-xfer-tiny', 'transfer', { user: 'bob', currency: 'SHD', amount: '0.50' }),
        store,
        now,
        rngFn,
      );
      expect(JSON.parse(xferTiny).data.embeds[0].color).toBe(COLORS.copper);
      expect(store.balance(bobIds.shdWallet)).toBe(1_039n);
      expect(store.balance(aliceIds.shdSink)).toBe(11n);

      // 0.01 SHD transfer rejected because min fee (0.01 SHD) leaves 0 for recipient
      const xferTooSmall = dispatchCommand(
        makeCtx('ix-xfer-too-small', 'transfer', { user: 'bob', currency: 'SHD', amount: '0.01' }),
        store,
        now,
        rngFn,
      );
      expect(JSON.parse(xferTooSmall).data.embeds[0].color).toBe(COLORS.oxblood);

      // Self-transfer rejected
      const xferSelf = dispatchCommand(
        makeCtx('ix-xfer-self', 'transfer', { user: 'alice', currency: 'SHD', amount: '1.00' }),
        store,
        now,
        rngFn,
      );
      expect(JSON.parse(xferSelf).data.embeds[0].color).toBe(COLORS.oxblood);

      // 5. /balance self (ephemeral) vs other (public)
      const balSelf = dispatchCommand(makeCtx('ix-bal-1', 'balance'), store, now, rngFn);
      expect(JSON.parse(balSelf).data.flags).toBe(MessageFlags.Ephemeral);

      const balBob = dispatchCommand(
        makeCtx('ix-bal-2', 'balance', { user: 'bob' }),
        store,
        now,
        rngFn,
      );
      expect(JSON.parse(balBob).data.flags).toBeUndefined();

      // 6. /audit-supply denied without Manage Server (0x20), allowed with "32"
      const auditDenied = dispatchCommand(
        makeCtx('ix-audit-1', 'audit-supply', {}, { permissions: '8' }),
        store,
        now,
        rngFn,
      );
      expect(JSON.parse(auditDenied).data.embeds[0].color).toBe(COLORS.oxblood);

      const auditOk = dispatchCommand(
        makeCtx('ix-audit-2', 'audit-supply', {}, { permissions: '32' }),
        store,
        now,
        rngFn,
      );
      const auditJson = JSON.parse(auditOk);
      expect(auditJson.data.embeds[0].color).toBe(COLORS.copper);
      expect(auditJson.data.embeds[0].fields[0].value).toContain('Account drift: **0.00 SHD**');
      expect(auditJson.data.embeds[0].fields[0].value).toContain('Ledger drift: **0.00 SHD**');
      expect(auditJson.data.embeds[0].fields[0].value).toContain('Unbalanced txs: **0**');
      expect(auditJson.data.embeds[0].fields[0].value).toContain('Acct/ledger mismatches: **0**');
      expect(auditJson.data.embeds[0].fields[1].value).toContain('Account drift: **0.0000 BLN**');
    } finally {
      store.close();
    }
  });

  it('logs unexpected internal errors with command, guild, and interaction context (P1 #9)', () => {
    const store = SqliteLedgerStore.open(':memory:');
    store.close(); // Force unexpected SqliteError on next query
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const raw = dispatchCommand(
        makeCtx('ix-err-1', 'balance', {}, { guildId: 'g-err', userId: 'alice' }),
        store,
        Date.UTC(2027, 0, 1),
        () => 0,
      );
      const parsed = JSON.parse(raw);
      expect(parsed.data.embeds[0].title).toBe('Internal Error');
      expect(errSpy).toHaveBeenCalledTimes(1);
      const logged = JSON.stringify(errSpy.mock.calls[0]);
      expect(logged).toContain('balance');
      expect(logged).toContain('g-err');
      expect(logged).toContain('ix-err-1');
    } finally {
      errSpy.mockRestore();
    }
  });
});
