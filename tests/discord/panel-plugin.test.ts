import { createLumen } from '@watispro1/lumenkit';
import {
  createMockButtonInteraction,
  createMockClient,
  createMockModalInteraction,
  createMockSelectInteraction,
  createMockSlashInteraction,
  createSilentLogger,
} from '@watispro1/lumenkit/testing';
import { type APIEmbed, MessageFlags } from 'discord-api-types/v10';
import type { ModalBuilder } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { COLORS } from '../../src/discord/embeds.js';
import { createCinderlodePlugin } from '../../src/plugins/cinderlode-plugin.js';
import { createCinderlodePanel, createPanelPlugin } from '../../src/plugins/panel-plugin.js';
import { SqliteLedgerStore, accountIds } from '../../src/storage/sqlite-store.js';

describe('Cinderlode /panel LumenKit plugin (definePanel)', () => {
  it('registers alongside createCinderlodePlugin without collisions and opens an ephemeral Mine panel', async () => {
    const store = SqliteLedgerStore.open(':memory:');
    const now = Date.UTC(2027, 0, 1, 12, 0, 0);
    const client = createMockClient({ ready: true });
    const lumen = createLumen(client, { logger: createSilentLogger() });

    try {
      await lumen.register(createCinderlodePlugin({ store, nowMs: () => now, rngInt: () => 0 }));
      await lumen.register(createPanelPlugin({ store, nowMs: () => now, rngInt: () => 0 }));

      const payloads = lumen.getSlashCommandPayloads();
      expect(payloads).toHaveLength(12);
      expect(payloads.map((p) => p.name)).toContain('panel');

      const open = createMockSlashInteraction('panel', {
        guildId: 'guild-1',
        userId: 'alice',
      });
      await lumen.handleInteraction(open.interaction);

      expect(open.replies).toHaveLength(1);
      expect(open.replies[0]?.method).toBe('reply');
      const replyPayload = open.replies[0]?.payload as {
        flags?: number;
        embeds?: APIEmbed[];
        components?: unknown[];
      };
      expect(replyPayload.flags).toBe(MessageFlags.Ephemeral);
      expect(replyPayload.embeds?.[0]?.title).toBe('Cinderlode Panel — Mine');
      expect(replyPayload.embeds?.[0]?.fields).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'Vein Stamina', value: '100/100' }),
          expect.objectContaining({ name: 'Pickaxe Heat', value: '0%' }),
        ]),
      );
      expect(replyPayload.components).toHaveLength(2);

      const openVault = createMockSlashInteraction('panel', {
        guildId: 'guild-1',
        userId: 'alice',
        optionValues: { tab: 'vault' },
      });
      await lumen.handleInteraction(openVault.interaction);
      const vaultPayload = openVault.replies[0]?.payload as { embeds?: APIEmbed[] };
      expect(vaultPayload.embeds?.[0]?.title).toBe('Cinderlode Panel — Vault (Tier 1)');

      await lumen.detach();
    } finally {
      store.close();
    }
  });

  it('rejects non-owners on every tab, action, select, and modal without mutating state or editing the panel', async () => {
    const store = SqliteLedgerStore.open(':memory:');
    const now = Date.UTC(2027, 0, 1, 12, 0, 0);
    const client = createMockClient({ ready: true });
    const lumen = createLumen(client, { logger: createSilentLogger() });

    try {
      const panel = createCinderlodePanel({ store, nowMs: () => now, rngInt: () => 0 });
      await lumen.register(createPanelPlugin({ store, nowMs: () => now, rngInt: () => 0 }));
      store.ensureUserAccounts('guild-1', 'alice', now);
      const aliceIds = accountIds('guild-1', 'alice');
      const ids = panel.createIds('alice', 'mine');

      // 1. Bob clicks Alice's Satchel tab
      const tabClick = createMockButtonInteraction(ids.tab('satchel'), {
        guildId: 'guild-1',
        userId: 'bob',
      });
      await lumen.handleInteraction(tabClick.interaction);
      expect(tabClick.replies).toHaveLength(1);
      expect(tabClick.replies[0]?.method).toBe('reply');
      expect((tabClick.replies[0]?.payload as { flags?: number }).flags).toBe(
        MessageFlags.Ephemeral,
      );

      // 2. Bob clicks Alice's Mine Depth 1 button
      const mineClick = createMockButtonInteraction(ids.action('mine', '1', 'mine'), {
        guildId: 'guild-1',
        userId: 'bob',
      });
      await lumen.handleInteraction(mineClick.interaction);
      expect(mineClick.replies).toHaveLength(1);
      expect(mineClick.replies[0]?.method).toBe('reply');
      expect(store.balance(aliceIds.shdWallet)).toBe(0n);

      // 3. Bob picks an ore in Alice's Furnace dropdown
      const orePick = createMockSelectInteraction(
        ids.select('ore', 'furnace'),
        ['ore_iron_slag'],
        { guildId: 'guild-1', userId: 'bob' },
      );
      await lumen.handleInteraction(orePick.interaction);
      expect(orePick.replies).toHaveLength(1);
      expect(orePick.replies[0]?.method).toBe('reply');

      // 4. Bob submits Alice's Deposit modal
      const modalSub = createMockModalInteraction(
        ids.modal('deposit', '0', 'vault'),
        { amount: '10.00' },
        { guildId: 'guild-1', userId: 'bob' },
      );
      await lumen.handleInteraction(modalSub.interaction);
      expect(modalSub.replies).toHaveLength(1);
      expect(modalSub.replies[0]?.method).toBe('reply');

      await lumen.detach();
    } finally {
      store.close();
    }
  });

  it('updates in place across Mine, Satchel, Furnace (dropdown + smelt all + modal), and Vault (deposit + withdraw + upgrade) while conserving ledger', async () => {
    const store = SqliteLedgerStore.open(':memory:');
    const now = Date.UTC(2027, 0, 1, 12, 0, 0);
    const client = createMockClient({ ready: true });
    const lumen = createLumen(client, { logger: createSilentLogger() });

    try {
      const panel = createCinderlodePanel({ store, nowMs: () => now, rngInt: () => 0 });
      await lumen.register(createPanelPlugin({ store, nowMs: () => now, rngInt: () => 0 }));
      const aliceIds = accountIds('guild-1', 'alice');
      const ids = panel.createIds('alice', 'mine');

      // 1. Mine Depth 1 in place
      const mine1 = createMockButtonInteraction(ids.action('mine', '1', 'mine'), {
        guildId: 'guild-1',
        userId: 'alice',
      });
      await lumen.handleInteraction(mine1.interaction);
      expect(mine1.replies).toHaveLength(1);
      expect(mine1.replies[0]?.method).toBe('update');
      const mine1Embed = (mine1.replies[0]?.payload as { embeds?: APIEmbed[] }).embeds?.[0];
      expect(mine1Embed?.color).toBe(COLORS.copper);
      expect(mine1Embed?.fields).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'Vein Stamina', value: '90/100' }),
          expect.objectContaining({ name: 'Pickaxe Heat', value: '15%' }),
        ]),
      );

      // 2. Mine Depth 2 in place (total 5 Copper Ore)
      const mine2 = createMockButtonInteraction(ids.action('mine', '2', 'mine'), {
        guildId: 'guild-1',
        userId: 'alice',
      });
      await lumen.handleInteraction(mine2.interaction);
      expect(mine2.replies[0]?.method).toBe('update');
      expect(store.getUserSnapshot('guild-1', 'alice', now).inventory).toEqual([
        { itemCode: 'ore_copper', quantity: 5n },
      ]);

      // 3. Switch to Satchel and claim daily in place
      const toSatchel = createMockButtonInteraction(ids.tab('satchel'), {
        guildId: 'guild-1',
        userId: 'alice',
      });
      await lumen.handleInteraction(toSatchel.interaction);
      expect(toSatchel.replies[0]?.method).toBe('update');
      expect((toSatchel.replies[0]?.payload as { embeds?: APIEmbed[] }).embeds?.[0]?.title).toBe(
        'Cinderlode Panel — Satchel',
      );

      const claimDaily = createMockButtonInteraction(ids.action('daily', '0', 'satchel'), {
        guildId: 'guild-1',
        userId: 'alice',
      });
      await lumen.handleInteraction(claimDaily.interaction);
      expect(claimDaily.replies[0]?.method).toBe('update');
      expect((claimDaily.replies[0]?.payload as { embeds?: APIEmbed[] }).embeds?.[0]?.color).toBe(
        COLORS.copper,
      );

      // 4. Furnace: select Copper Ore, open Smelt modal, submit 2, then Smelt All remaining 3
      const pickOre = createMockSelectInteraction(
        ids.select('ore', 'furnace'),
        ['ore_copper'],
        { guildId: 'guild-1', userId: 'alice' },
      );
      await lumen.handleInteraction(pickOre.interaction);
      expect(pickOre.replies[0]?.method).toBe('update');
      expect((pickOre.replies[0]?.payload as { embeds?: APIEmbed[] }).embeds?.[0]?.title).toBe(
        'Cinderlode Panel — Furnace',
      );

      const openSmeltModal = createMockButtonInteraction(
        ids.action('smelt_modal', 'ore_copper', 'furnace'),
        { guildId: 'guild-1', userId: 'alice' },
      );
      await lumen.handleInteraction(openSmeltModal.interaction);
      expect(openSmeltModal.replies).toHaveLength(1);
      expect(openSmeltModal.replies[0]?.method).toBe('showModal');
      const smeltModalId = (openSmeltModal.replies[0]?.payload as ModalBuilder).toJSON().custom_id;

      const submitSmelt = createMockModalInteraction(
        smeltModalId,
        { amount: '2' },
        { guildId: 'guild-1', userId: 'alice' },
      );
      await lumen.handleInteraction(submitSmelt.interaction);
      expect(submitSmelt.replies).toHaveLength(1);
      expect(submitSmelt.replies[0]?.method).toBe('update');
      expect(store.getUserSnapshot('guild-1', 'alice', now).inventory).toEqual([
        { itemCode: 'ore_copper', quantity: 3n },
      ]);

      const smeltAll = createMockButtonInteraction(
        ids.action('smelt_all', 'ore_copper', 'furnace'),
        { guildId: 'guild-1', userId: 'alice' },
      );
      await lumen.handleInteraction(smeltAll.interaction);
      expect(smeltAll.replies[0]?.method).toBe('update');
      expect(store.getUserSnapshot('guild-1', 'alice', now).inventory).toEqual([]);

      // 5. Vault: Deposit modal, Withdraw modal, Upgrade (insufficient -> seeded -> Tier 2)
      const depModalBtn = createMockButtonInteraction(ids.action('dep_modal', '0', 'vault'), {
        guildId: 'guild-1',
        userId: 'alice',
      });
      await lumen.handleInteraction(depModalBtn.interaction);
      expect(depModalBtn.replies[0]?.method).toBe('showModal');
      const depModalId = (depModalBtn.replies[0]?.payload as ModalBuilder).toJSON().custom_id;

      const submitDep = createMockModalInteraction(
        depModalId,
        { amount: '20.00' },
        { guildId: 'guild-1', userId: 'alice' },
      );
      await lumen.handleInteraction(submitDep.interaction);
      expect(submitDep.replies[0]?.method).toBe('update');
      expect(store.balance(aliceIds.shdBank)).toBe(2_000n);

      const submitWd = createMockModalInteraction(
        ids.modal('withdraw', '0', 'vault'),
        { amount: '5.00' },
        { guildId: 'guild-1', userId: 'alice' },
      );
      await lumen.handleInteraction(submitWd.interaction);
      expect(submitWd.replies[0]?.method).toBe('update');
      expect(store.balance(aliceIds.shdBank)).toBe(1_500n);

      const upgradeFail = createMockButtonInteraction(ids.action('upgrade', '0', 'vault'), {
        guildId: 'guild-1',
        userId: 'alice',
      });
      await lumen.handleInteraction(upgradeFail.interaction);
      expect(upgradeFail.replies[0]?.method).toBe('update');
      expect((upgradeFail.replies[0]?.payload as { embeds?: APIEmbed[] }).embeds?.[0]?.color).toBe(
        COLORS.oxblood,
      );

      store.mintAtomic({
        guildId: 'guild-1',
        toAccountId: aliceIds.shdWallet,
        currency: 'SHD',
        amountMinor: 100_000n,
        reasonCode: 'test_seed',
        actorUserId: 'alice',
        idempotencyKey: 'seed-upgrade-1',
        nowMs: now,
      });

      const upgradeOk = createMockButtonInteraction(ids.action('upgrade', '0', 'vault'), {
        guildId: 'guild-1',
        userId: 'alice',
      });
      await lumen.handleInteraction(upgradeOk.interaction);
      expect(upgradeOk.replies[0]?.method).toBe('update');
      expect((upgradeOk.replies[0]?.payload as { embeds?: APIEmbed[] }).embeds?.[0]?.title).toBe(
        'Cinderlode Panel — Vault (Tier 2)',
      );

      expect(store.auditGuild('guild-1').healthy).toBe(true);
      await lumen.detach();
    } finally {
      store.close();
    }
  });

  it('reloads fresh DB state on every click so an old panel cannot act on stale numbers', async () => {
    const store = SqliteLedgerStore.open(':memory:');
    let now = Date.UTC(2027, 0, 1, 12, 0, 0);
    const client = createMockClient({ ready: true });
    const lumen = createLumen(client, { logger: createSilentLogger() });

    try {
      const panel = createCinderlodePanel({ store, nowMs: () => now, rngInt: () => 0 });
      await lumen.register(createPanelPlugin({ store, nowMs: () => now, rngInt: () => 0 }));
      const aliceIds = accountIds('guild-1', 'alice');
      const ids = panel.createIds('alice', 'mine');

      const open = createMockSlashInteraction('panel', {
        guildId: 'guild-1',
        userId: 'alice',
      });
      await lumen.handleInteraction(open.interaction);

      store.mineAtomic('guild-1', 'alice', 3, 'ext-1', now, 0);
      store.mineAtomic('guild-1', 'alice', 3, 'ext-2', now, 0);
      store.mineAtomic('guild-1', 'alice', 3, 'ext-3', now, 0);
      const walletBeforeClick = store.balance(aliceIds.shdWallet);

      const staleMine = createMockButtonInteraction(ids.action('mine', '1', 'mine'), {
        guildId: 'guild-1',
        userId: 'alice',
      });
      await lumen.handleInteraction(staleMine.interaction);
      expect(staleMine.replies[0]?.method).toBe('update');
      const staleEmbed = (staleMine.replies[0]?.payload as { embeds?: APIEmbed[] }).embeds?.[0];
      expect(staleEmbed?.color).toBe(COLORS.oxblood);
      expect(staleEmbed?.description).toContain('Overheated');
      expect(store.balance(aliceIds.shdWallet)).toBe(walletBeforeClick);

      now += 10 * 60_000;
      const refresh = createMockButtonInteraction(ids.action('refresh', '0', 'mine'), {
        guildId: 'guild-1',
        userId: 'alice',
      });
      await lumen.handleInteraction(refresh.interaction);
      expect(refresh.replies[0]?.method).toBe('update');
      expect((refresh.replies[0]?.payload as { embeds?: APIEmbed[] }).embeds?.[0]?.fields).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'Pickaxe Heat', value: '50%' }),
          expect.objectContaining({ name: 'Vein Stamina', value: '17/100' }),
        ]),
      );

      await lumen.detach();
    } finally {
      store.close();
    }
  });
});
