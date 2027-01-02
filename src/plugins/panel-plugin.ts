import crypto from 'node:crypto';
import {
  type SlashCommandBuilderLike,
  type SlashCommandDefinition,
  createCustomIdCodec,
  defineComponent,
  definePlugin,
  guildOnly,
} from '@watispro1/lumenkit';
import {
  type APIEmbed,
  type APIEmbedField,
  type APIInteractionResponse,
  ApplicationCommandOptionType,
  ApplicationCommandType,
  MessageFlags,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
} from 'discord-api-types/v10';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { type CommandContext, dispatchCommand } from '../discord/commands.js';
import { COLORS } from '../discord/embeds.js';
import { formatMinor } from '../domain/currency.js';
import { MAX_VAULT_TIER, vaultUpgradeCost } from '../domain/economy.js';
import { MAX_STAMINA, ORE_LABELS, OVERHEAT_THRESHOLD, type OreCode } from '../domain/mining.js';
import { SMELT_RECIPES, isOreCode } from '../domain/smelting.js';
import type { SqliteLedgerStore, UserSnapshot } from '../storage/sqlite-store.js';

export type PanelTab = 'mine' | 'satchel' | 'furnace' | 'vault';

const PANEL_TABS: readonly PanelTab[] = ['mine', 'satchel', 'furnace', 'vault'];
const ORE_CODES: readonly OreCode[] = [
  'ore_copper',
  'ore_iron_slag',
  'ore_deep_quartz',
  'ore_oxblood_core',
];

const MODAL_INPUT_ID = 'amount';

export const PANEL_COMMAND_DEFINITION: RESTPostAPIChatInputApplicationCommandsJSONBody = {
  name: 'panel',
  type: ApplicationCommandType.ChatInput,
  description: 'Open your private Cinderlode control panel (Mine, Satchel, Furnace, Vault).',
  options: [
    {
      name: 'tab',
      type: ApplicationCommandOptionType.String,
      description: 'Starting tab to open (default: Mine).',
      required: false,
      choices: [
        { name: 'Mine', value: 'mine' },
        { name: 'Satchel', value: 'satchel' },
        { name: 'Furnace', value: 'furnace' },
        { name: 'Vault', value: 'vault' },
      ],
    },
  ],
};

/** Tab switch button codec (`lk:cl-ptab:v1:<ownerId>:<tab>`). */
export const panelTabCodec = createCustomIdCodec('cl-ptab', {
  ownerId: 'string',
  tab: 'string',
});

/** Tab action button codec (`lk:cl-pact:v1:<ownerId>:<tab>:<action>:<arg>`). */
export const panelActionCodec = createCustomIdCodec('cl-pact', {
  ownerId: 'string',
  tab: 'string',
  action: 'string',
  arg: 'string',
});

/** Furnace ore dropdown codec (`lk:cl-pore:v1:<ownerId>`). */
export const panelOreSelectCodec = createCustomIdCodec('cl-pore', {
  ownerId: 'string',
});

/** Panel amount modal codec (`lk:cl-pmod:v1:<ownerId>:<tab>:<action>:<arg>`). */
export const panelModalCodec = createCustomIdCodec('cl-pmod', {
  ownerId: 'string',
  tab: 'string',
  action: 'string',
  arg: 'string',
});

export interface PanelPluginOptions {
  readonly store: SqliteLedgerStore;
  readonly nowMs?: () => number;
  readonly rngInt?: (max: number) => number;
}

interface PanelNotice {
  readonly ok: boolean;
  readonly title: string;
  readonly text: string;
}

interface RenderedPanel {
  readonly embeds: [APIEmbed];
  readonly components: Array<ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<StringSelectMenuBuilder>>;
}

function isPanelTab(value: string): value is PanelTab {
  return (PANEL_TABS as readonly string[]).includes(value);
}

function inventoryMap(snap: UserSnapshot): Map<OreCode, bigint> {
  const map = new Map<OreCode, bigint>();
  for (const item of snap.inventory) {
    if (isOreCode(item.itemCode)) {
      map.set(item.itemCode, item.quantity);
    }
  }
  return map;
}

function pickDefaultOre(snap: UserSnapshot, preferred?: string): OreCode {
  if (preferred && isOreCode(preferred)) {
    return preferred;
  }
  for (const item of snap.inventory) {
    if (item.quantity > 0n && isOreCode(item.itemCode)) {
      return item.itemCode;
    }
  }
  return 'ore_copper';
}

function formatNotice(notice?: PanelNotice): string {
  if (!notice) {
    return '';
  }
  const prefix = notice.ok ? '**Last Action:**' : '**Notice:**';
  return `${prefix} ${notice.title} — ${notice.text}\n\n`;
}

function buildTabRow(ownerId: string, activeTab: PanelTab): ActionRowBuilder<ButtonBuilder> {
  const labels: Record<PanelTab, string> = {
    mine: 'Mine',
    satchel: 'Satchel',
    furnace: 'Furnace',
    vault: 'Vault',
  };
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    ...PANEL_TABS.map((tab) =>
      new ButtonBuilder()
        .setCustomId(panelTabCodec.build({ ownerId, tab }))
        .setLabel(labels[tab])
        .setStyle(tab === activeTab ? ButtonStyle.Primary : ButtonStyle.Secondary),
    ),
  );
}

function renderPanel(
  ownerId: string,
  tab: PanelTab,
  snap: UserSnapshot,
  selectedOreRaw?: string,
  notice?: PanelNotice,
): RenderedPanel {
  const tabRow = buildTabRow(ownerId, tab);
  const color = notice ? (notice.ok ? COLORS.copper : COLORS.oxblood) : COLORS.obsidian;
  const noticeBlock = formatNotice(notice);
  const inv = inventoryMap(snap);

  if (tab === 'mine') {
    const overheated = snap.heat > OVERHEAT_THRESHOLD;
    const heatDisplay = overheated
      ? `${snap.heat}% (OVERHEATED — cool to ${OVERHEAT_THRESHOLD}%)`
      : `${snap.heat}%`;
    const oreSummary =
      snap.inventory.length === 0
        ? 'Empty'
        : snap.inventory
            .map((i) => `${isOreCode(i.itemCode) ? ORE_LABELS[i.itemCode] : i.itemCode}: ${i.quantity.toString()}`)
            .join(' · ');

    const embed: APIEmbed = {
      color,
      title: 'Cinderlode Panel — Mine',
      description: `${noticeBlock}Choose a vein depth to extract raw ore and Shards.`,
      fields: [
        { name: 'Vein Stamina', value: `${snap.stamina}/${MAX_STAMINA}`, inline: true },
        { name: 'Pickaxe Heat', value: heatDisplay, inline: true },
        { name: 'Shard Wallet', value: formatMinor('SHD', snap.shdWallet), inline: true },
        { name: 'Raw Ore in Satchel', value: oreSummary, inline: false },
      ],
      footer: { text: 'Live state reloaded on every click' },
    };

    const actionRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(panelActionCodec.build({ ownerId, tab: 'mine', action: 'mine', arg: '1' }))
        .setLabel('Depth 1 (10 Stam)')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(panelActionCodec.build({ ownerId, tab: 'mine', action: 'mine', arg: '2' }))
        .setLabel('Depth 2 (18 Stam)')
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(panelActionCodec.build({ ownerId, tab: 'mine', action: 'mine', arg: '3' }))
        .setLabel('Depth 3 (28 Stam)')
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId(panelActionCodec.build({ ownerId, tab: 'mine', action: 'refresh', arg: '0' }))
        .setLabel('Refresh')
        .setStyle(ButtonStyle.Secondary),
    );

    return { embeds: [embed], components: [tabRow, actionRow] };
  }

  if (tab === 'satchel') {
    const oreLines =
      snap.inventory.length === 0
        ? 'No raw ore in satchel. Switch to **Mine** to extract ore.'
        : snap.inventory
            .map(
              (i) =>
                `• **${isOreCode(i.itemCode) ? ORE_LABELS[i.itemCode] : i.itemCode}**: \`${i.quantity.toString()}\``,
            )
            .join('\n');

    const embed: APIEmbed = {
      color,
      title: 'Cinderlode Panel — Satchel',
      description: `${noticeBlock}${oreLines}`,
      fields: [
        { name: 'Shard Wallet', value: formatMinor('SHD', snap.shdWallet), inline: true },
        { name: 'Bank Vault', value: formatMinor('SHD', snap.shdBank), inline: true },
        { name: 'Bullion', value: formatMinor('BLN', snap.blnWallet), inline: true },
        { name: 'Vein Stamina', value: `${snap.stamina}/${MAX_STAMINA}`, inline: true },
        { name: 'Pickaxe Heat', value: `${snap.heat}%`, inline: true },
        { name: 'Daily Streak', value: `Day ${snap.dailyStreak}`, inline: true },
      ],
      footer: { text: 'Live state reloaded on every click' },
    };

    const actionRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(panelActionCodec.build({ ownerId, tab: 'satchel', action: 'daily', arg: '0' }))
        .setLabel('Claim Daily')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(panelActionCodec.build({ ownerId, tab: 'satchel', action: 'refresh', arg: '0' }))
        .setLabel('Refresh')
        .setStyle(ButtonStyle.Secondary),
    );

    return { embeds: [embed], components: [tabRow, actionRow] };
  }

  if (tab === 'furnace') {
    const selectedOre = pickDefaultOre(snap, selectedOreRaw);
    const selectedQty = inv.get(selectedOre) ?? 0n;
    const selectedRecipe = SMELT_RECIPES[selectedOre];

    const recipeFields: APIEmbedField[] = ORE_CODES.map((code) => {
      const r = SMELT_RECIPES[code];
      const qty = inv.get(code) ?? 0n;
      const marker = code === selectedOre ? '▸ ' : '';
      return {
        name: `${marker}${r.oreLabel} (Have: ${qty.toString()})`,
        value: `Yield: ${formatMinor(r.outputCurrency, r.grossPerUnitMinor)}/ore · Fuel: ${formatMinor('SHD', r.fuelPerUnitShdMinor)}`,
        inline: true,
      };
    });

    const embed: APIEmbed = {
      color,
      title: 'Cinderlode Panel — Furnace',
      description: `${noticeBlock}Selected: **${selectedRecipe.oreLabel}** (\`${selectedQty.toString()}\` in satchel) · Wallet: **${formatMinor('SHD', snap.shdWallet)}** · Bullion: **${formatMinor('BLN', snap.blnWallet)}**`,
      fields: recipeFields,
      footer: { text: '4% refining fee + Shard fuel · Live state reloaded on every click' },
    };

    const selectRow = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(panelOreSelectCodec.build({ ownerId }))
        .setPlaceholder('Select an ore to smelt...')
        .addOptions(
          ...ORE_CODES.map((code) => {
            const r = SMELT_RECIPES[code];
            const qty = inv.get(code) ?? 0n;
            return new StringSelectMenuOptionBuilder()
              .setLabel(`${r.oreLabel} (${qty.toString()})`)
              .setValue(code)
              .setDescription(
                `-> ${r.outputCurrency} | Fuel ${formatMinor('SHD', r.fuelPerUnitShdMinor)}/ore`,
              )
              .setDefault(code === selectedOre);
          }),
        ),
    );

    const actionRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(
          panelActionCodec.build({
            ownerId,
            tab: 'furnace',
            action: 'smelt_all',
            arg: selectedOre,
          }),
        )
        .setLabel(`Smelt All (${selectedQty.toString()})`)
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(
          panelActionCodec.build({
            ownerId,
            tab: 'furnace',
            action: 'smelt_modal',
            arg: selectedOre,
          }),
        )
        .setLabel('Smelt Amount...')
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(
          panelActionCodec.build({
            ownerId,
            tab: 'furnace',
            action: 'refresh',
            arg: selectedOre,
          }),
        )
        .setLabel('Refresh')
        .setStyle(ButtonStyle.Secondary),
    );

    return { embeds: [embed], components: [tabRow, selectRow, actionRow] };
  }

  // tab === 'vault'
  const atMaxTier = snap.vaultTier >= MAX_VAULT_TIER;
  const nextUpgradeText = atMaxTier
    ? 'Maximum tier reached'
    : `Tier ${snap.vaultTier + 1} costs **${formatMinor('SHD', vaultUpgradeCost(snap.vaultTier + 1))}**`;

  const embed: APIEmbed = {
    color,
    title: `Cinderlode Panel — Vault (Tier ${snap.vaultTier})`,
    description: `${noticeBlock}Stored **${formatMinor('SHD', snap.shdBank)}** / **${formatMinor('SHD', snap.vaultCap)}**`,
    fields: [
      { name: 'Shard Wallet', value: formatMinor('SHD', snap.shdWallet), inline: true },
      { name: 'Bank Vault', value: formatMinor('SHD', snap.shdBank), inline: true },
      { name: 'Next Upgrade', value: nextUpgradeText, inline: false },
    ],
    footer: { text: 'Live state reloaded on every click' },
  };

  const actionRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(panelActionCodec.build({ ownerId, tab: 'vault', action: 'dep_all', arg: '0' }))
      .setLabel('Deposit All')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(panelActionCodec.build({ ownerId, tab: 'vault', action: 'dep_modal', arg: '0' }))
      .setLabel('Deposit...')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(panelActionCodec.build({ ownerId, tab: 'vault', action: 'wd_all', arg: '0' }))
      .setLabel('Withdraw All')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(panelActionCodec.build({ ownerId, tab: 'vault', action: 'wd_modal', arg: '0' }))
      .setLabel('Withdraw...')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(panelActionCodec.build({ ownerId, tab: 'vault', action: 'upgrade', arg: '0' }))
      .setLabel(atMaxTier ? 'Max Tier' : `Upgrade (T${snap.vaultTier + 1})`)
      .setStyle(ButtonStyle.Danger)
      .setDisabled(atMaxTier),
  );

  return { embeds: [embed], components: [tabRow, actionRow] };
}

function runCommandForNotice(
  commandName: string,
  options: Map<string, string | number | boolean>,
  interaction: {
    readonly id?: string;
    readonly guildId: string;
    readonly user: { readonly id: string };
    readonly memberPermissions?: { readonly bitfield: bigint } | null;
  },
  store: SqliteLedgerStore,
  nowMs: number,
  rngInt: (max: number) => number,
): PanelNotice {
  const ctx: CommandContext = {
    interactionId:
      typeof interaction.id === 'string' && interaction.id.length > 0
        ? interaction.id
        : crypto.randomUUID(),
    guildId: interaction.guildId,
    userId: interaction.user.id,
    permissions: interaction.memberPermissions
      ? interaction.memberPermissions.bitfield.toString()
      : undefined,
    commandName,
    options,
  };

  const raw = JSON.parse(dispatchCommand(ctx, store, nowMs, rngInt)) as APIInteractionResponse;
  const data = 'data' in raw && raw.data ? (raw.data as { embeds?: APIEmbed[] }) : {};
  const embed = data.embeds?.[0];
  const ok = embed?.color !== COLORS.oxblood;
  return {
    ok,
    title: embed?.title ?? commandName,
    text: embed?.description ?? (ok ? 'Done.' : 'Action failed.'),
  };
}

interface UpdatableInteraction {
  update?(options: Record<string, unknown>): Promise<unknown>;
  reply(options: Record<string, unknown>): Promise<unknown>;
}

async function updateInPlace(
  interaction: UpdatableInteraction,
  rendered: RenderedPanel,
): Promise<void> {
  const payload: Record<string, unknown> = {
    embeds: rendered.embeds,
    components: rendered.components,
  };
  if (typeof interaction.update === 'function') {
    await interaction.update(payload);
    return;
  }
  await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
}

async function rejectNonOwner(interaction: {
  reply(options: Record<string, unknown>): Promise<unknown>;
}): Promise<void> {
  await interaction.reply({
    content: 'This panel belongs to another miner. Run `/panel` to open your own.',
    flags: MessageFlags.Ephemeral,
  });
}

function buildAmountModal(
  customId: string,
  title: string,
  label: string,
  placeholder: string,
): ModalBuilder {
  const input = new TextInputBuilder()
    .setCustomId(MODAL_INPUT_ID)
    .setLabel(label)
    .setPlaceholder(placeholder)
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(24);

  return new ModalBuilder()
    .setCustomId(customId)
    .setTitle(title)
    .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
}

/**
 * Builds the Cinderlode `/panel` plugin for `@watispro1/lumenkit`.
 *
 * Enforces:
 * 1. In-place message updates (`interaction.update`) on every click/select/modal submit.
 * 2. Owner ID encoded in every component and modal `customId` (rejects other users ephemerally).
 * 3. Zero duplicated game rules — delegates all mutations to `dispatchCommand`.
 * 4. Fresh DB state reload (`store.getUserSnapshot`) on every interaction.
 */
export function createPanelPlugin(options: PanelPluginOptions) {
  const { store, nowMs, rngInt } = options;
  const clock = nowMs ?? Date.now;
  const rng = rngInt ?? ((max: number) => crypto.randomInt(0, max));

  const panelCommand: SlashCommandDefinition = {
    kind: 'slash',
    name: PANEL_COMMAND_DEFINITION.name,
    description: PANEL_COMMAND_DEFINITION.description,
    builder: {
      toJSON: () => PANEL_COMMAND_DEFINITION,
    } as unknown as SlashCommandBuilderLike,
    async execute({ interaction }) {
      if (!interaction.guildId) {
        await interaction.reply({
          content: 'Cinderlode panels must be opened inside a Discord server.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const rawTab =
        typeof interaction.options?.getString === 'function'
          ? interaction.options.getString('tab')
          : null;
      const tab: PanelTab = rawTab && isPanelTab(rawTab) ? rawTab : 'mine';
      const snap = store.getUserSnapshot(interaction.guildId, interaction.user.id, clock());
      const rendered = renderPanel(interaction.user.id, tab, snap);

      await interaction.reply({
        embeds: rendered.embeds,
        components: rendered.components,
        flags: MessageFlags.Ephemeral,
      });
    },
  };

  const tabButton = defineComponent({
    kind: 'button',
    customId: panelTabCodec,
    async execute({ interaction, params }) {
      if (interaction.user.id !== params.ownerId) {
        await rejectNonOwner(interaction as unknown as UpdatableInteraction);
        return;
      }
      if (!interaction.guildId) {
        await interaction.reply({
          content: 'Cinderlode panels must be used inside a Discord server.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const tab: PanelTab = isPanelTab(params.tab) ? params.tab : 'mine';
      const snap = store.getUserSnapshot(interaction.guildId, interaction.user.id, clock());
      const rendered = renderPanel(params.ownerId, tab, snap);
      await updateInPlace(interaction as unknown as UpdatableInteraction, rendered);
    },
  });

  const oreSelect = defineComponent({
    kind: 'stringSelect',
    customId: panelOreSelectCodec,
    async execute({ interaction, params }) {
      if (interaction.user.id !== params.ownerId) {
        await rejectNonOwner(interaction as unknown as UpdatableInteraction);
        return;
      }
      if (!interaction.guildId) {
        await interaction.reply({
          content: 'Cinderlode panels must be used inside a Discord server.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const picked = interaction.values[0];
      const snap = store.getUserSnapshot(interaction.guildId, interaction.user.id, clock());
      const rendered = renderPanel(params.ownerId, 'furnace', snap, picked);
      await updateInPlace(interaction as unknown as UpdatableInteraction, rendered);
    },
  });

  const actionButton = defineComponent({
    kind: 'button',
    customId: panelActionCodec,
    async execute({ interaction, params }) {
      if (interaction.user.id !== params.ownerId) {
        await rejectNonOwner(interaction as unknown as UpdatableInteraction);
        return;
      }
      if (!interaction.guildId) {
        await interaction.reply({
          content: 'Cinderlode panels must be used inside a Discord server.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const tab: PanelTab = isPanelTab(params.tab) ? params.tab : 'mine';

      // Modal-opening actions show a popup without mutating state yet
      if (params.action === 'smelt_modal') {
        const oreCode: OreCode = isOreCode(params.arg) ? params.arg : 'ore_copper';
        const modal = buildAmountModal(
          panelModalCodec.build({
            ownerId: params.ownerId,
            tab: 'furnace',
            action: 'smelt',
            arg: oreCode,
          }),
          `Smelt ${ORE_LABELS[oreCode]}`,
          'Quantity to smelt (whole number or "all")',
          'e.g. 5 or all',
        );
        await interaction.showModal(modal);
        return;
      }

      if (params.action === 'dep_modal') {
        const modal = buildAmountModal(
          panelModalCodec.build({
            ownerId: params.ownerId,
            tab: 'vault',
            action: 'deposit',
            arg: '0',
          }),
          'Deposit Shards into Vault',
          'Amount in SHD (or "all")',
          'e.g. 50.00 or all',
        );
        await interaction.showModal(modal);
        return;
      }

      if (params.action === 'wd_modal') {
        const modal = buildAmountModal(
          panelModalCodec.build({
            ownerId: params.ownerId,
            tab: 'vault',
            action: 'withdraw',
            arg: '0',
          }),
          'Withdraw Shards from Vault',
          'Amount in SHD (or "all")',
          'e.g. 25.00 or all',
        );
        await interaction.showModal(modal);
        return;
      }

      const now = clock();
      let notice: PanelNotice | undefined;
      let selectedOre: string | undefined = tab === 'furnace' ? params.arg : undefined;

      const cmdInteraction = {
        id: interaction.id,
        guildId: interaction.guildId,
        user: interaction.user,
        memberPermissions: interaction.memberPermissions,
      };

      if (params.action === 'mine') {
        const depth = Number.parseInt(params.arg, 10);
        const opts = new Map<string, string | number | boolean>([
          ['depth', depth >= 1 && depth <= 3 ? depth : 1],
        ]);
        notice = runCommandForNotice('mine', opts, cmdInteraction, store, now, rng);
      } else if (params.action === 'daily') {
        notice = runCommandForNotice('daily', new Map(), cmdInteraction, store, now, rng);
      } else if (params.action === 'smelt_all') {
        const oreCode: OreCode = isOreCode(params.arg) ? params.arg : 'ore_copper';
        selectedOre = oreCode;
        const opts = new Map<string, string | number | boolean>([
          ['ore', oreCode],
          ['quantity', 'all'],
        ]);
        notice = runCommandForNotice('smelt', opts, cmdInteraction, store, now, rng);
      } else if (params.action === 'dep_all') {
        const opts = new Map<string, string | number | boolean>([['amount', 'all']]);
        notice = runCommandForNotice('deposit', opts, cmdInteraction, store, now, rng);
      } else if (params.action === 'wd_all') {
        const opts = new Map<string, string | number | boolean>([['amount', 'all']]);
        notice = runCommandForNotice('withdraw', opts, cmdInteraction, store, now, rng);
      } else if (params.action === 'upgrade') {
        const opts = new Map<string, string | number | boolean>([['action', 'upgrade']]);
        notice = runCommandForNotice('vault', opts, cmdInteraction, store, now, rng);
      }

      const snap = store.getUserSnapshot(interaction.guildId, interaction.user.id, now);
      const rendered = renderPanel(params.ownerId, tab, snap, selectedOre, notice);
      await updateInPlace(interaction as unknown as UpdatableInteraction, rendered);
    },
  });

  const amountModal = defineComponent({
    kind: 'modal',
    customId: panelModalCodec,
    async execute({ interaction, params }) {
      if (interaction.user.id !== params.ownerId) {
        await rejectNonOwner(interaction as unknown as UpdatableInteraction);
        return;
      }
      if (!interaction.guildId) {
        await interaction.reply({
          content: 'Cinderlode panels must be used inside a Discord server.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const rawInput = interaction.fields.getTextInputValue(MODAL_INPUT_ID).trim();
      const now = clock();
      const tab: PanelTab = isPanelTab(params.tab) ? params.tab : 'vault';
      let selectedOre: string | undefined;
      let notice: PanelNotice;

      const cmdInteraction = {
        id: interaction.id,
        guildId: interaction.guildId,
        user: interaction.user,
        memberPermissions: interaction.memberPermissions,
      };

      if (params.action === 'smelt') {
        const oreCode: OreCode = isOreCode(params.arg) ? params.arg : 'ore_copper';
        selectedOre = oreCode;
        const opts = new Map<string, string | number | boolean>([
          ['ore', oreCode],
          ['quantity', rawInput],
        ]);
        notice = runCommandForNotice('smelt', opts, cmdInteraction, store, now, rng);
      } else if (params.action === 'deposit') {
        const opts = new Map<string, string | number | boolean>([['amount', rawInput]]);
        notice = runCommandForNotice('deposit', opts, cmdInteraction, store, now, rng);
      } else if (params.action === 'withdraw') {
        const opts = new Map<string, string | number | boolean>([['amount', rawInput]]);
        notice = runCommandForNotice('withdraw', opts, cmdInteraction, store, now, rng);
      } else {
        notice = { ok: false, title: 'Unknown Action', text: 'Unsupported modal action.' };
      }

      const snap = store.getUserSnapshot(interaction.guildId, interaction.user.id, now);
      const rendered = renderPanel(params.ownerId, tab, snap, selectedOre, notice);

      const modalInteraction = interaction as unknown as UpdatableInteraction & {
        isFromMessage?: () => boolean;
      };
      if (
        typeof modalInteraction.isFromMessage === 'function' &&
        modalInteraction.isFromMessage() &&
        typeof modalInteraction.update === 'function'
      ) {
        await modalInteraction.update({
          embeds: rendered.embeds,
          components: rendered.components,
        });
        return;
      }

      await updateInPlace(modalInteraction, rendered);
    },
  });

  return definePlugin({
    name: 'cinderlode-panel',
    version: '0.1.0',
    guards: [guildOnly()],
    commands: [panelCommand],
    components: [tabButton, oreSelect, actionButton, amountModal],
    onLoad(ctx) {
      ctx.logger.info('Cinderlode panel plugin loaded (/panel + 4 typed component handlers).');
    },
    onError(error, info, ctx) {
      ctx.logger.error(`Cinderlode panel error during phase=${info.phase}`, error);
    },
  });
}
