import { MessageFlags } from 'discord-api-types/v10';
import { describe, expect, it } from 'vitest';
import { COLORS } from '../../src/discord/embeds.js';
import {
  type GatewayOption,
  type GatewaySlashInteraction,
  handleGatewaySlashInteraction,
} from '../../src/discord/gateway-handler.js';
import { SqliteLedgerStore, accountIds } from '../../src/storage/sqlite-store.js';

interface RecordedCalls {
  deferredWith: Array<{ flags?: number } | undefined>;
  repliedWith: Array<Record<string, unknown>>;
  editedWith: Array<Record<string, unknown>>;
  followedUpWith: Array<Record<string, unknown>>;
}

function makeFakeInteraction(params: {
  id: string;
  commandName: string;
  guildId?: string | null;
  userId?: string;
  permissions?: bigint | null;
  options?: GatewayOption[];
}): { interaction: GatewaySlashInteraction; calls: RecordedCalls } {
  const calls: RecordedCalls = {
    deferredWith: [],
    repliedWith: [],
    editedWith: [],
    followedUpWith: [],
  };
  let deferred = false;
  let replied = false;

  const interaction: GatewaySlashInteraction = {
    id: params.id,
    guildId: params.guildId === undefined ? 'g1' : params.guildId,
    user: { id: params.userId ?? 'alice' },
    memberPermissions:
      params.permissions === undefined
        ? { bitfield: 0n }
        : params.permissions === null
          ? null
          : { bitfield: params.permissions },
    commandName: params.commandName,
    options: { data: params.options ?? [] },
    get deferred() {
      return deferred;
    },
    get replied() {
      return replied;
    },
    async deferReply(opts) {
      deferred = true;
      calls.deferredWith.push(opts);
    },
    async reply(opts) {
      replied = true;
      calls.repliedWith.push(opts);
    },
    async editReply(opts) {
      replied = true;
      calls.editedWith.push(opts);
    },
    async followUp(opts) {
      calls.followedUpWith.push(opts);
    },
  };

  return { interaction, calls };
}

describe('Discord Gateway slash interaction adapter', () => {
  it('routes /daily, /transfer (1% fee), DM rejection, and deferred /audit-supply through the ledger', async () => {
    const store = SqliteLedgerStore.open(':memory:');
    const now = Date.UTC(2026, 11, 31, 12, 0, 0);
    const nowFn = () => now;
    const rngFn = () => 0;
    const aliceIds = accountIds('g1', 'alice');
    const bobIds = accountIds('g1', 'bob');

    try {
      // 1. DM rejection
      const dm = makeFakeInteraction({ id: 'gw-dm', commandName: 'daily', guildId: null });
      await handleGatewaySlashInteraction(dm.interaction, store, nowFn, rngFn);
      expect(dm.calls.repliedWith).toHaveLength(1);
      expect(dm.calls.repliedWith[0]?.['flags']).toBe(MessageFlags.Ephemeral);

      // 2. /daily
      const daily = makeFakeInteraction({ id: 'gw-daily', commandName: 'daily' });
      await handleGatewaySlashInteraction(daily.interaction, store, nowFn, rngFn);
      expect(daily.calls.repliedWith).toHaveLength(1);
      expect(store.balance(aliceIds.shdWallet)).toBe(10_000n);

      // 3. /transfer 10.00 SHD (1% fee = 0.10 SHD burned to sink)
      const xfer = makeFakeInteraction({
        id: 'gw-xfer',
        commandName: 'transfer',
        options: [
          { name: 'user', value: 'bob' },
          { name: 'currency', value: 'SHD' },
          { name: 'amount', value: '10.00' },
        ],
      });
      await handleGatewaySlashInteraction(xfer.interaction, store, nowFn, rngFn);
      expect(xfer.calls.repliedWith).toHaveLength(1);
      expect(store.balance(bobIds.shdWallet)).toBe(990n);
      expect(store.balance(aliceIds.shdSink)).toBe(10n);

      // 4. /audit-supply defers ephemerally and edits original reply without flags
      const audit = makeFakeInteraction({
        id: 'gw-audit',
        commandName: 'audit-supply',
        permissions: 32n,
      });
      await handleGatewaySlashInteraction(audit.interaction, store, nowFn, rngFn);
      expect(audit.calls.deferredWith).toEqual([{ flags: MessageFlags.Ephemeral }]);
      expect(audit.calls.repliedWith).toHaveLength(0);
      expect(audit.calls.editedWith).toHaveLength(1);
      expect(audit.calls.editedWith[0]?.['flags']).toBeUndefined();
      const embeds = audit.calls.editedWith[0]?.['embeds'] as Array<{ color?: number; title?: string }>;
      expect(embeds[0]?.color).toBe(COLORS.copper);
      expect(embeds[0]?.title).toBe('Supply Audit — Conserved');
    } finally {
      store.close();
    }
  });
});
