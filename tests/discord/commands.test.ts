import {
  ApplicationCommandOptionType,
  InteractionResponseType,
  InteractionType,
  MessageFlags,
} from 'discord-api-types/v10';
import { describe, expect, it } from 'vitest';
import { COLORS } from '../../src/discord/embeds.js';
import { handleInteraction } from '../../src/discord/interactions.js';
import { SqliteLedgerStore, accountIds } from '../../src/storage/sqlite-store.js';

function makeCmd(
  id: string,
  name: string,
  options: Array<{ name: string; type: ApplicationCommandOptionType; value: string | number }> = [],
  overrides: { guildId?: string; userId?: string; permissions?: string } = {},
) {
  return {
    id,
    type: InteractionType.ApplicationCommand,
    guild_id: overrides.guildId ?? 'g1',
    member: {
      user: { id: overrides.userId ?? 'alice', username: 'alice' },
      permissions: overrides.permissions ?? '0',
    },
    data: {
      id: 'cmd-1',
      name,
      type: 1,
      options,
    },
  };
}

describe('Cinderlode playable-loop slash commands & idempotency', () => {
  it('handles /daily, /mine, /deposit, /withdraw, /transfer, /balance, and /audit-supply with replay idempotency', () => {
    const store = SqliteLedgerStore.open(':memory:');
    const now = Date.UTC(2026, 11, 30, 12, 0, 0);
    const nowFn = () => now;
    const rngFn = () => 0; // deterministic copper ore roll
    const aliceIds = accountIds('g1', 'alice');
    const bobIds = accountIds('g1', 'bob');

    try {
      // 1. /daily + exact webhook replay (same interaction.id)
      const daily1 = handleInteraction(makeCmd('ix-daily-1', 'daily'), store, nowFn, rngFn);
      expect(daily1.status).toBe(200);
      const daily1Json = JSON.parse(daily1.body);
      expect(daily1Json.type).toBe(InteractionResponseType.ChannelMessageWithSource);
      expect(daily1Json.data.flags).toBe(MessageFlags.Ephemeral);
      expect(daily1Json.data.embeds[0].color).toBe(COLORS.copper);
      expect(store.balance(aliceIds.shdWallet)).toBe(10_000n);

      const dailyReplay = handleInteraction(makeCmd('ix-daily-1', 'daily'), store, nowFn, rngFn);
      expect(dailyReplay.status).toBe(200);
      expect(dailyReplay.body).toBe(daily1.body);
      expect(store.balance(aliceIds.shdWallet)).toBe(10_000n); // zero double-mint

      // Second /daily with NEW interaction.id on same UTC day fails with Oxblood embed
      const dailyDup = handleInteraction(makeCmd('ix-daily-2', 'daily'), store, nowFn, rngFn);
      expect(dailyDup.status).toBe(200);
      const dailyDupJson = JSON.parse(dailyDup.body);
      expect(dailyDupJson.data.embeds[0].color).toBe(COLORS.oxblood);

      // 2. /mine depth 1 + duplicate replay
      const mine1 = handleInteraction(
        makeCmd('ix-mine-1', 'mine', [
          { name: 'depth', type: ApplicationCommandOptionType.Integer, value: 1 },
        ]),
        store,
        nowFn,
        rngFn,
      );
      expect(mine1.status).toBe(200);
      const balAfterMine = store.balance(aliceIds.shdWallet);
      expect(balAfterMine).toBeGreaterThan(10_000n);

      const mineReplay = handleInteraction(
        makeCmd('ix-mine-1', 'mine', [
          { name: 'depth', type: ApplicationCommandOptionType.Integer, value: 1 },
        ]),
        store,
        nowFn,
        rngFn,
      );
      expect(mineReplay.body).toBe(mine1.body);
      expect(store.balance(aliceIds.shdWallet)).toBe(balAfterMine);

      // 3. /deposit all + /withdraw 25.00
      const dep = handleInteraction(
        makeCmd('ix-dep-1', 'deposit', [
          { name: 'amount', type: ApplicationCommandOptionType.String, value: 'all' },
        ]),
        store,
        nowFn,
        rngFn,
      );
      expect(dep.status).toBe(200);
      expect(store.balance(aliceIds.shdWallet)).toBe(0n);
      expect(store.balance(aliceIds.shdBank)).toBe(balAfterMine);

      const wd = handleInteraction(
        makeCmd('ix-wd-1', 'withdraw', [
          { name: 'amount', type: ApplicationCommandOptionType.String, value: '25.00' },
        ]),
        store,
        nowFn,
        rngFn,
      );
      expect(wd.status).toBe(200);
      expect(store.balance(aliceIds.shdWallet)).toBe(2_500n);

      // 4. /transfer 10.00 SHD to bob (1% fee = 0.10 SHD burned to sink, 9.90 SHD to bob) + replay
      const xfer = handleInteraction(
        makeCmd('ix-xfer-1', 'transfer', [
          { name: 'user', type: ApplicationCommandOptionType.User, value: 'bob' },
          { name: 'currency', type: ApplicationCommandOptionType.String, value: 'SHD' },
          { name: 'amount', type: ApplicationCommandOptionType.String, value: '10.00' },
        ]),
        store,
        nowFn,
        rngFn,
      );
      expect(xfer.status).toBe(200);
      const xferJson = JSON.parse(xfer.body);
      expect(xferJson.data.flags).toBeUndefined(); // public receipt
      expect(store.balance(bobIds.shdWallet)).toBe(990n); // 9.90 SHD net
      expect(store.balance(aliceIds.shdSink)).toBe(10n); // 0.10 SHD burned
      expect(store.balance(aliceIds.shdWallet)).toBe(1_500n); // 25.00 - 10.00

      const xferReplay = handleInteraction(
        makeCmd('ix-xfer-1', 'transfer', [
          { name: 'user', type: ApplicationCommandOptionType.User, value: 'bob' },
          { name: 'currency', type: ApplicationCommandOptionType.String, value: 'SHD' },
          { name: 'amount', type: ApplicationCommandOptionType.String, value: '10.00' },
        ]),
        store,
        nowFn,
        rngFn,
      );
      expect(xferReplay.body).toBe(xfer.body);
      expect(store.balance(bobIds.shdWallet)).toBe(990n);

      // Tiny transfer (0.50 SHD) burns minimum 0.01 SHD (1 fleck) and delivers 0.49 SHD
      const xferTiny = handleInteraction(
        makeCmd('ix-xfer-tiny', 'transfer', [
          { name: 'user', type: ApplicationCommandOptionType.User, value: 'bob' },
          { name: 'currency', type: ApplicationCommandOptionType.String, value: 'SHD' },
          { name: 'amount', type: ApplicationCommandOptionType.String, value: '0.50' },
        ]),
        store,
        nowFn,
        rngFn,
      );
      expect(JSON.parse(xferTiny.body).data.embeds[0].color).toBe(COLORS.copper);
      expect(store.balance(bobIds.shdWallet)).toBe(1_039n); // 990 + 49
      expect(store.balance(aliceIds.shdSink)).toBe(11n); // 10 + 1

      // 0.01 SHD transfer is rejected because min fee (0.01 SHD) would leave 0 for recipient
      const xferTooSmall = handleInteraction(
        makeCmd('ix-xfer-too-small', 'transfer', [
          { name: 'user', type: ApplicationCommandOptionType.User, value: 'bob' },
          { name: 'currency', type: ApplicationCommandOptionType.String, value: 'SHD' },
          { name: 'amount', type: ApplicationCommandOptionType.String, value: '0.01' },
        ]),
        store,
        nowFn,
        rngFn,
      );
      expect(JSON.parse(xferTooSmall.body).data.embeds[0].color).toBe(COLORS.oxblood);

      // Self-transfer is rejected
      const xferSelf = handleInteraction(
        makeCmd('ix-xfer-self', 'transfer', [
          { name: 'user', type: ApplicationCommandOptionType.User, value: 'alice' },
          { name: 'currency', type: ApplicationCommandOptionType.String, value: 'SHD' },
          { name: 'amount', type: ApplicationCommandOptionType.String, value: '1.00' },
        ]),
        store,
        nowFn,
        rngFn,
      );
      expect(JSON.parse(xferSelf.body).data.embeds[0].color).toBe(COLORS.oxblood);

      // 5. /balance self (ephemeral) vs other (public)
      const balSelf = handleInteraction(makeCmd('ix-bal-1', 'balance'), store, nowFn, rngFn);
      expect(JSON.parse(balSelf.body).data.flags).toBe(MessageFlags.Ephemeral);

      const balBob = handleInteraction(
        makeCmd('ix-bal-2', 'balance', [
          { name: 'user', type: ApplicationCommandOptionType.User, value: 'bob' },
        ]),
        store,
        nowFn,
        rngFn,
      );
      expect(JSON.parse(balBob.body).data.flags).toBeUndefined();

      // 6. /audit-supply denied without Manage Server (0x20), allowed with "32" (sync fallback when no token)
      const auditDenied = handleInteraction(
        makeCmd('ix-audit-1', 'audit-supply', [], { permissions: '8' }),
        store,
        nowFn,
        rngFn,
      );
      expect(JSON.parse(auditDenied.body).data.embeds[0].color).toBe(COLORS.oxblood);

      const auditOk = handleInteraction(
        makeCmd('ix-audit-2', 'audit-supply', [], { permissions: '32' }),
        store,
        nowFn,
        rngFn,
      );
      const auditJson = JSON.parse(auditOk.body);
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
});
