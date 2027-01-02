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
import {
  createPanelPlugin,
  panelActionCodec,
  panelModalCodec,
  panelOreSelectCodec,
  panelTabCodec,
} from '../../src/plugins/panel-plugin.js';
import { SqliteLedgerStore, accountIds } from '../../src/storage/sqlite-store.js';

interface UpdateRecord {
  readonly embeds?: APIEmbed[];
  readonly components?: unknown[];
}

function attachUpdateSpy<T extends object>(interaction: T): UpdateRecord[] {
  const updates: UpdateRecord[] = [];
  (interaction as Record<string, unknown>)['update'] = async (payload: UpdateRecord) => {
    updates.push(payload);
    return payload;
  };
  return updates;
}

function attachModalSpy<T extends object>(interaction: T): ModalBuilder[] {
  const modals: ModalBuilder[] = [];
  (interaction as Record<string, unknown>)['showModal'] = async (modal: ModalBuilder) => {
    modals.push(modal);
    return modal;
  };
  return modals;
}

describe('Cinderlode /panel LumenKit plugin', () => {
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

      // Opening directly on Vault tab via optional tab choice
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
      await lumen.register(createPanelPlugin({ store, nowMs: () => now, rngInt: () => 0 }));
      store.ensureUserAccounts('guild-1', 'alice', now);
      const aliceIds = accountIds('guild-1', 'alice');

      // 1. Bob clicks Alice's Satchel tab
      const tabClick = createMockButtonInteraction(
        panelTabCodec.build({ ownerId: 'alice', tab: 'satchel' }),
        { guildId: 'guild-1', userId: 'bob' },
      );
      const tabUpdates = attachUpdateSpy(tabClick.interaction);
      await lumen.handleInteraction(tabClick.interaction);
      expect(tabUpdates).toHaveLength(0);
      expect(tabClick.replies).toHaveLength(1);
      expect((tabClick.replies[0]?.payload as { flags?: number }).flags).toBe(
        MessageFlags.Ephemeral,
      );

      // 2. Bob clicks Alice's Mine Depth 1 button
      const mineClick = createMockButtonInteraction(
        panelActionCodec.build({ ownerId: 'alice', tab: 'mine', action: 'mine', arg: '1' }),
        { guildId: 'guild-1', userId: 'bob' },
      );
      const mineUpdates = attachUpdateSpy(mineClick.interaction);
      await lumen.handleInteraction(mineClick.interaction);
      expect(mineUpdates).toHaveLength(0);
      expect(mineClick.replies).toHaveLength(1);
      expect(store.balance(aliceIds.shdWallet)).toBe(0n);

      // 3. Bob picks an ore in Alice's Furnace dropdown
      const orePick = createMockSelectInteraction(
        panelOreSelectCodec.build({ ownerId: 'alice' }),
        ['ore_iron_slag'],
        { guildId: 'guild-1', userId: 'bob' },
      );
      const selectUpdates = attachUpdateSpy(orePick.interaction);
      await lumen.handleInteraction(orePick.interaction);
      expect(selectUpdates).toHaveLength(0);
      expect(orePick.replies).toHaveLength(1);

      // 4. Bob submits Alice's Deposit modal
      const modalSub = createMockModalInteraction(
        panelModalCodec.build({ ownerId: 'alice', tab: 'vault', action: 'deposit', arg: '0' }),
        { amount: '10.00' },
        { guildId: 'guild-1', userId: 'bob' },
      );
      const modalUpdates = attachUpdateSpy(modalSub.interaction);
      await lumen.handleInteraction(modalSub.interaction);
      expect(modalUpdates).toHaveLength(0);
      expect(modalSub.replies).toHaveLength(1);

      await lumen.detach();
    } finally {
      store.close();
    }
  });

  it('updates in place across Mine, Satchel, Furnace (dropdown + smelt all + modal), and Vault (deposit + withdraw + upgrade) while conserving ledger', async () => {
    const store = SqliteLedgerStore.open(':memory:');
    let now = Date.UTC(2027, 0, 1, 12, 0, 0);
    const client = createMockClient({ ready: true });
    const lumen = createLumen(client, { logger: createSilentLogger() });

    try {
      await lumen.register(createPanelPlugin({ store, nowMs: () => now, rngInt: () => 0 }));
      const aliceIds = accountIds('guild-1', 'alice');

      // 1. Mine Depth 1 in place (roll=0 -> 2x Copper Ore + 17.50 SHD, stamina 90, heat 15%)
      const mine1 = createMockButtonInteraction(
        panelActionCodec.build({ ownerId: 'alice', tab: 'mine', action: 'mine', arg: '1' }),
        { guildId: 'guild-1', userId: 'alice' },
      );
      const mine1Updates = attachUpdateSpy(mine1.interaction);
      await lumen.handleInteraction(mine1.interaction);
      expect(mine1.replies).toHaveLength(0);
      expect(mine1Updates).toHaveLength(1);
      expect(mine1Updates[0]?.embeds?.[0]?.color).toBe(COLORS.copper);
      expect(mine1Updates[0]?.embeds?.[0]?.fields).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'Vein Stamina', value: '90/100' }),
          expect.objectContaining({ name: 'Pickaxe Heat', value: '15%' }),
        ]),
      );

      // 2. Mine Depth 2 in place (roll=0 -> +3 Copper Ore = 5 total)
      const mine2 = createMockButtonInteraction(
        panelActionCodec.build({ ownerId: 'alice', tab: 'mine', action: 'mine', arg: '2' }),
        { guildId: 'guild-1', userId: 'alice' },
      );
      const mine2Updates = attachUpdateSpy(mine2.interaction);
      await lumen.handleInteraction(mine2.interaction);
      expect(mine2Updates).toHaveLength(1);
      expect(store.getUserSnapshot('guild-1', 'alice', now).inventory).toEqual([
        { itemCode: 'ore_copper', quantity: 5n },
      ]);

      // 3. Switch to Satchel and claim daily in place
      const toSatchel = createMockButtonInteraction(
        panelTabCodec.build({ ownerId: 'alice', tab: 'satchel' }),
        { guildId: 'guild-1', userId: 'alice' },
      );
      const satchelUpdates = attachUpdateSpy(toSatchel.interaction);
      await lumen.handleInteraction(toSatchel.interaction);
      expect(satchelUpdates).toHaveLength(1);
      expect(satchelUpdates[0]?.embeds?.[0]?.title).toBe('Cinderlode Panel — Satchel');

      const claimDaily = createMockButtonInteraction(
        panelActionCodec.build({ ownerId: 'alice', tab: 'satchel', action: 'daily', arg: '0' }),
        { guildId: 'guild-1', userId: 'alice' },
      );
      const dailyUpdates = attachUpdateSpy(claimDaily.interaction);
      await lumen.handleInteraction(claimDaily.interaction);
      expect(dailyUpdates).toHaveLength(1);
      expect(dailyUpdates[0]?.embeds?.[0]?.color).toBe(COLORS.copper);

      // 4. Switch to Furnace, select Copper Ore in dropdown, open Smelt modal, submit 2 ore, then Smelt All remaining 3
      const pickOre = createMockSelectInteraction(
        panelOreSelectCodec.build({ ownerId: 'alice' }),
        ['ore_copper'],
        { guildId: 'guild-1', userId: 'alice' },
      );
      const pickUpdates = attachUpdateSpy(pickOre.interaction);
      await lumen.handleInteraction(pickOre.interaction);
      expect(pickUpdates).toHaveLength(1);
      expect(pickUpdates[0]?.embeds?.[0]?.title).toBe('Cinderlode Panel — Furnace');

      const openSmeltModal = createMockButtonInteraction(
        panelActionCodec.build({
          ownerId: 'alice',
          tab: 'furnace',
          action: 'smelt_modal',
          arg: 'ore_copper',
        }),
        { guildId: 'guild-1', userId: 'alice' },
      );
      const shownModals = attachModalSpy(openSmeltModal.interaction);
      await lumen.handleInteraction(openSmeltModal.interaction);
      expect(shownModals).toHaveLength(1);
      expect(shownModals[0]?.toJSON().custom_id).toBe(
        panelModalCodec.build({
          ownerId: 'alice',
          tab: 'furnace',
          action: 'smelt',
          arg: 'ore_copper',
        }),
      );

      const submitSmelt = createMockModalInteraction(
        shownModals[0]!.toJSON().custom_id,
        { amount: '2' },
        { guildId: 'guild-1', userId: 'alice' },
      );
      (submitSmelt.interaction as unknown as Record<string, unknown>)['isFromMessage'] = () => true;
      const smeltModalUpdates = attachUpdateSpy(submitSmelt.interaction);
      await lumen.handleInteraction(submitSmelt.interaction);
      expect(submitSmelt.replies).toHaveLength(0);
      expect(smeltModalUpdates).toHaveLength(1);
      expect(smeltModalUpdates[0]?.embeds?.[0]?.color).toBe(COLORS.copper);
      expect(store.getUserSnapshot('guild-1', 'alice', now).inventory).toEqual([
        { itemCode: 'ore_copper', quantity: 3n },
      ]);

      const smeltAll = createMockButtonInteraction(
        panelActionCodec.build({
          ownerId: 'alice',
          tab: 'furnace',
          action: 'smelt_all',
          arg: 'ore_copper',
        }),
        { guildId: 'guild-1', userId: 'alice' },
      );
      const smeltAllUpdates = attachUpdateSpy(smeltAll.interaction);
      await lumen.handleInteraction(smeltAll.interaction);
      expect(smeltAllUpdates).toHaveLength(1);
      expect(store.getUserSnapshot('guild-1', 'alice', now).inventory).toEqual([]);

      // 5. Vault: Deposit via modal (20.00 SHD), Withdraw via modal (5.00 SHD), Deposit All, Withdraw All, and Upgrade
      const depModalBtn = createMockButtonInteraction(
        panelActionCodec.build({ ownerId: 'alice', tab: 'vault', action: 'dep_modal', arg: '0' }),
        { guildId: 'guild-1', userId: 'alice' },
      );
      const depModals = attachModalSpy(depModalBtn.interaction);
      await lumen.handleInteraction(depModalBtn.interaction);
      expect(depModals).toHaveLength(1);

      const submitDep = createMockModalInteraction(
        depModals[0]!.toJSON().custom_id,
        { amount: '20.00' },
        { guildId: 'guild-1', userId: 'alice' },
      );
      (submitDep.interaction as unknown as Record<string, unknown>)['isFromMessage'] = () => true;
      const depUpdates = attachUpdateSpy(submitDep.interaction);
      await lumen.handleInteraction(submitDep.interaction);
      expect(depUpdates).toHaveLength(1);
      expect(store.balance(aliceIds.shdBank)).toBe(2_000n);

      const submitWd = createMockModalInteraction(
        panelModalCodec.build({ ownerId: 'alice', tab: 'vault', action: 'withdraw', arg: '0' }),
        { amount: '5.00' },
        { guildId: 'guild-1', userId: 'alice' },
      );
      (submitWd.interaction as unknown as Record<string, unknown>)['isFromMessage'] = () => true;
      const wdUpdates = attachUpdateSpy(submitWd.interaction);
      await lumen.handleInteraction(submitWd.interaction);
      expect(wdUpdates).toHaveLength(1);
      expect(store.balance(aliceIds.shdBank)).toBe(1_500n);

      // Upgrade vault to Tier 2 (costs 1000.00 SHD = 100_000 flecks) — fails cleanly when wallet is below cost
      const upgradeFail = createMockButtonInteraction(
        panelActionCodec.build({ ownerId: 'alice', tab: 'vault', action: 'upgrade', arg: '0' }),
        { guildId: 'guild-1', userId: 'alice' },
      );
      const upgradeFailUpdates = attachUpdateSpy(upgradeFail.interaction);
      await lumen.handleInteraction(upgradeFail.interaction);
      expect(upgradeFailUpdates).toHaveLength(1);
      expect(upgradeFailUpdates[0]?.embeds?.[0]?.color).toBe(COLORS.oxblood);

      // Mint enough SHD for Tier 2 upgrade, then click Upgrade again -> succeeds and updates panel to Tier 2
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

      const upgradeOk = createMockButtonInteraction(
        panelActionCodec.build({ ownerId: 'alice', tab: 'vault', action: 'upgrade', arg: '0' }),
        { guildId: 'guild-1', userId: 'alice' },
      );
      const upgradeOkUpdates = attachUpdateSpy(upgradeOk.interaction);
      await lumen.handleInteraction(upgradeOk.interaction);
      expect(upgradeOkUpdates).toHaveLength(1);
      expect(upgradeOkUpdates[0]?.embeds?.[0]?.color).toBe(COLORS.copper);
      expect(upgradeOkUpdates[0]?.embeds?.[0]?.title).toBe('Cinderlode Panel — Vault (Tier 2)');

      // Double-entry ledger remains strictly conserved across all panel actions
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
      await lumen.register(createPanelPlugin({ store, nowMs: () => now, rngInt: () => 0 }));
      const aliceIds = accountIds('guild-1', 'alice');

      // Open panel while Alice has 100 stamina, 0% heat, 0 SHD
      const open = createMockSlashInteraction('panel', {
        guildId: 'guild-1',
        userId: 'alice',
      });
      await lumen.handleInteraction(open.interaction);

      // Mutate DB outside the panel: mine 3x at depth 3 to push heat to 100% (overheated)
      store.mineAtomic('guild-1', 'alice', 3, 'ext-1', now, 0);
      store.mineAtomic('guild-1', 'alice', 3, 'ext-2', now, 0);
      store.mineAtomic('guild-1', 'alice', 3, 'ext-3', now, 0);
      const walletBeforeClick = store.balance(aliceIds.shdWallet);

      // Click Depth 1 on the old panel -> must reload DB, see 100% heat, reject with Overheated notice, and NOT mint
      const staleMine = createMockButtonInteraction(
        panelActionCodec.build({ ownerId: 'alice', tab: 'mine', action: 'mine', arg: '1' }),
        { guildId: 'guild-1', userId: 'alice' },
      );
      const staleUpdates = attachUpdateSpy(staleMine.interaction);
      await lumen.handleInteraction(staleMine.interaction);

      expect(staleUpdates).toHaveLength(1);
      expect(staleUpdates[0]?.embeds?.[0]?.color).toBe(COLORS.oxblood);
      expect(staleUpdates[0]?.embeds?.[0]?.description).toContain('Overheated');
      expect(store.balance(aliceIds.shdWallet)).toBe(walletBeforeClick);

      // Advance clock by 10 minutes (heat cools 50% -> 50%, stamina regens +1) and click Refresh
      now += 10 * 60_000;
      const refresh = createMockButtonInteraction(
        panelActionCodec.build({ ownerId: 'alice', tab: 'mine', action: 'refresh', arg: '0' }),
        { guildId: 'guild-1', userId: 'alice' },
      );
      const refreshUpdates = attachUpdateSpy(refresh.interaction);
      await lumen.handleInteraction(refresh.interaction);

      expect(refreshUpdates).toHaveLength(1);
      expect(refreshUpdates[0]?.embeds?.[0]?.fields).toEqual(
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
