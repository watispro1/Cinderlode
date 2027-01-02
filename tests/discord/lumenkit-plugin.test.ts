import { createLumen } from '@watispro1/lumenkit';
import {
  createMockButtonInteraction,
  createMockClient,
  createMockSlashInteraction,
  createSilentLogger,
} from '@watispro1/lumenkit/testing';
import { PermissionFlagsBits } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { COLORS } from '../../src/discord/embeds.js';
import {
  LEDGER_STORE_SERVICE,
  cinderlodeButtonCodec,
  createCinderlodePlugin,
} from '../../src/plugins/cinderlode-plugin.js';
import { SqliteLedgerStore, accountIds } from '../../src/storage/sqlite-store.js';

describe('Cinderlode @watispro1/lumenkit plugin', () => {
  it('registers all 12 commands, enforces LumenKit guards, handles typed buttons, and executes full economy loop offline', async () => {
    const store = SqliteLedgerStore.open(':memory:');
    const now = Date.UTC(2027, 0, 1, 12, 0, 0);
    const client = createMockClient({ ready: true });
    const lumen = createLumen(client, { logger: createSilentLogger() });

    try {
      await lumen.register(
        createCinderlodePlugin({
          store,
          nowMs: () => now,
          rngInt: () => 0,
        }),
      );

      // 1. All 12 slash commands exposed for LumenKit deployCommands()
      const payloads = lumen.getSlashCommandPayloads();
      expect(payloads.map((p) => p.name)).toEqual([
        'balance',
        'daily',
        'mine',
        'inventory',
        'smelt',
        'vault',
        'npc',
        'deposit',
        'withdraw',
        'transfer',
        'panel',
        'audit-supply',
      ]);

      // Service token registered in LumenKit container
      expect(lumen.getService(LEDGER_STORE_SERVICE)).toBe(store);

      const aliceIds = accountIds('guild-1', 'alice');
      const bobIds = accountIds('guild-1', 'bob');

      // 2. Plugin-level guildOnly() guard blocks DMs
      const dm = createMockSlashInteraction('daily', {
        guildId: null,
        userId: 'alice',
      });
      await lumen.handleInteraction(dm.interaction);
      expect(dm.replies.length).toBeGreaterThan(0);
      expect(() => store.balance(aliceIds.shdWallet)).toThrowError('Account not found');

      // 3. /daily mints 100.00 SHD and attaches animated avatar GIF
      const daily = createMockSlashInteraction('daily', {
        guildId: 'guild-1',
        userId: 'alice',
      });
      await lumen.handleInteraction(daily.interaction);
      expect(daily.replies).toHaveLength(1);
      expect(store.balance(aliceIds.shdWallet)).toBe(10_000n);

      // 4. /mine extracts ore and attaches typed LumenKit quick-action buttons + animated mining GIF
      const mine = createMockSlashInteraction('mine', {
        guildId: 'guild-1',
        userId: 'alice',
        optionValues: { depth: 1 },
      });
      await lumen.handleInteraction(mine.interaction);
      const minePayload = mine.replies[0]?.payload as {
        components?: unknown[];
        files?: Array<{ name: string }>;
      };
      expect(minePayload.components).toHaveLength(1);
      expect(minePayload.files?.[0]?.name).toBe('anim_mining_vein.gif');

      // 4b. /npc displays animated Assayer Vex portrait GIF
      const npc = createMockSlashInteraction('npc', {
        guildId: 'guild-1',
        userId: 'alice',
        optionValues: { character: 'assayer_vex' },
      });
      await lumen.handleInteraction(npc.interaction);
      const npcPayload = npc.replies[0]?.payload as { files?: Array<{ name: string }> };
      expect(npcPayload.files?.[0]?.name).toBe('npc_assayer_vex.gif');

      // Clicking "Mine Depth 1 Again" button executes mining through LumenKit defineComponent
      const mineBtn = createMockButtonInteraction(
        cinderlodeButtonCodec.build({ action: 'mine', depth: 1 }),
        { guildId: 'guild-1', userId: 'alice' },
      );
      await lumen.handleInteraction(mineBtn.interaction);
      expect(mineBtn.replies).toHaveLength(1);

      // 5. /inventory and /smelt copper ore into Shards
      const inv = createMockSlashInteraction('inventory', {
        guildId: 'guild-1',
        userId: 'alice',
      });
      await lumen.handleInteraction(inv.interaction);
      expect(inv.replies).toHaveLength(1);

      const smelt = createMockSlashInteraction('smelt', {
        guildId: 'guild-1',
        userId: 'alice',
        optionValues: { ore: 'ore_copper', quantity: 'all' },
      });
      await lumen.handleInteraction(smelt.interaction);
      expect(smelt.replies).toHaveLength(1);

      // 6. /vault status (read-only)
      const vaultStatus = createMockSlashInteraction('vault', {
        guildId: 'guild-1',
        userId: 'alice',
      });
      await lumen.handleInteraction(vaultStatus.interaction);
      expect(vaultStatus.replies).toHaveLength(1);

      // 7. /transfer 10.00 SHD burns 1% (0.10 SHD) to sink and sends 9.90 SHD to bob
      const xfer = createMockSlashInteraction('transfer', {
        guildId: 'guild-1',
        userId: 'alice',
        optionValues: {
          user: 'bob',
          currency: 'SHD',
          amount: '10.00',
        },
      });
      await lumen.handleInteraction(xfer.interaction);
      expect(store.balance(bobIds.shdWallet)).toBe(990n);

      // 8. /audit-supply blocked without ManageGuild by LumenKit requirePermissions guard
      const auditDenied = createMockSlashInteraction('audit-supply', {
        guildId: 'guild-1',
        userId: 'alice',
        memberPermissions: 0n,
      });
      await lumen.handleInteraction(auditDenied.interaction);
      expect(auditDenied.replies.some((r) => r.method === 'deferReply')).toBe(false);

      // 9. /audit-supply allowed with ManageGuild, defers and edits with conserved audit embed
      const auditOk = createMockSlashInteraction('audit-supply', {
        guildId: 'guild-1',
        userId: 'admin',
        memberPermissions: PermissionFlagsBits.ManageGuild,
      });
      await lumen.handleInteraction(auditOk.interaction);
      expect(auditOk.replies.map((r) => r.method)).toEqual(['deferReply', 'editReply']);
      const editPayload = auditOk.replies[1]?.payload as {
        embeds?: Array<{ title?: string; color?: number }>;
      };
      expect(editPayload.embeds?.[0]?.color).toBe(COLORS.copper);
      expect(editPayload.embeds?.[0]?.title).toBe('Supply Audit — Conserved');

      await lumen.detach();
    } finally {
      store.close();
    }
  });
});
