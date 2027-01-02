import crypto from 'node:crypto';
import {
  type DefinedPanel,
  definePanel,
  definePlugin,
  guildOnly,
} from '@watispro1/lumenkit';
import {
  type APIEmbed,
  type APIEmbedField,
  type APIInteractionResponse,
  ApplicationCommandOptionType,
  ApplicationCommandType,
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

/**
 * Builds the Cinderlode `/panel` definition using LumenKit's native `definePanel` primitive.
 */
export function createCinderlodePanel(options: PanelPluginOptions): DefinedPanel<PanelTab> {
  const { store, nowMs, rngInt } = options;
  const clock = nowMs ?? Date.now;
  const rng = rngInt ?? ((max: number) => crypto.randomInt(0, max));

  return definePanel<UserSnapshot, PanelTab, PanelNotice>({
    id: 'cl-p',
    commandName: 'panel',
    description: PANEL_COMMAND_DEFINITION.description,
    tabs: [
      { id: 'mine', label: 'Mine' },
      { id: 'satchel', label: 'Satchel' },
      { id: 'furnace', label: 'Furnace' },
      { id: 'vault', label: 'Vault' },
    ],
    defaultTab: 'mine',
    ephemeral: true,
    nonOwnerMessage: 'This panel belongs to another miner. Run `/panel` to open your own.',
    guildOnlyMessage: 'Cinderlode panels must be used inside a Discord server.',

    loadState: ({ guildId, userId }) => store.getUserSnapshot(guildId, userId, clock()),

    onAction({ action, arg, tab, guildId, interaction, ids }) {
      if (action === 'smelt_modal') {
        const oreCode: OreCode = isOreCode(arg) ? arg : 'ore_copper';
        return {
          modal: buildAmountModal(
            ids.modal('smelt', oreCode, 'furnace'),
            `Smelt ${ORE_LABELS[oreCode]}`,
            'Quantity to smelt (whole number or "all")',
            'e.g. 5 or all',
          ),
        };
      }

      if (action === 'dep_modal') {
        return {
          modal: buildAmountModal(
            ids.modal('deposit', '0', 'vault'),
            'Deposit Shards into Vault',
            'Amount in SHD (or "all")',
            'e.g. 50.00 or all',
          ),
        };
      }

      if (action === 'wd_modal') {
        return {
          modal: buildAmountModal(
            ids.modal('withdraw', '0', 'vault'),
            'Withdraw Shards from Vault',
            'Amount in SHD (or "all")',
            'e.g. 25.00 or all',
          ),
        };
      }

      const now = clock();
      const cmdInteraction = {
        id: interaction.id,
        guildId,
        user: interaction.user,
        memberPermissions: interaction.memberPermissions,
      };

      if (action === 'mine') {
        const depth = Number.parseInt(arg, 10);
        const opts = new Map<string, string | number | boolean>([
          ['depth', depth >= 1 && depth <= 3 ? depth : 1],
        ]);
        return { notice: runCommandForNotice('mine', opts, cmdInteraction, store, now, rng) };
      }

      if (action === 'daily') {
        return { notice: runCommandForNotice('daily', new Map(), cmdInteraction, store, now, rng) };
      }

      if (action === 'smelt_all') {
        const oreCode: OreCode = isOreCode(arg) ? arg : 'ore_copper';
        const opts = new Map<string, string | number | boolean>([
          ['ore', oreCode],
          ['quantity', 'all'],
        ]);
        return {
          selection: oreCode,
          notice: runCommandForNotice('smelt', opts, cmdInteraction, store, now, rng),
        };
      }

      if (action === 'dep_all') {
        const opts = new Map<string, string | number | boolean>([['amount', 'all']]);
        return { notice: runCommandForNotice('deposit', opts, cmdInteraction, store, now, rng) };
      }

      if (action === 'wd_all') {
        const opts = new Map<string, string | number | boolean>([['amount', 'all']]);
        return { notice: runCommandForNotice('withdraw', opts, cmdInteraction, store, now, rng) };
      }

      if (action === 'upgrade') {
        const opts = new Map<string, string | number | boolean>([['action', 'upgrade']]);
        return { notice: runCommandForNotice('vault', opts, cmdInteraction, store, now, rng) };
      }

      return tab === 'furnace' ? { selection: arg } : undefined;
    },

    onSelect({ values }) {
      const picked = values[0];
      return { tab: 'furnace', ...(picked ? { selection: picked } : {}) };
    },

    onModal({ modalId, arg, guildId, interaction }) {
      const rawInput = interaction.fields.getTextInputValue(MODAL_INPUT_ID).trim();
      const now = clock();
      const cmdInteraction = {
        id: interaction.id,
        guildId,
        user: interaction.user,
        memberPermissions: interaction.memberPermissions,
      };

      if (modalId === 'smelt') {
        const oreCode: OreCode = isOreCode(arg) ? arg : 'ore_copper';
        const opts = new Map<string, string | number | boolean>([
          ['ore', oreCode],
          ['quantity', rawInput],
        ]);
        return {
          tab: 'furnace',
          selection: oreCode,
          notice: runCommandForNotice('smelt', opts, cmdInteraction, store, now, rng),
        };
      }

      if (modalId === 'deposit') {
        const opts = new Map<string, string | number | boolean>([['amount', rawInput]]);
        return {
          tab: 'vault',
          notice: runCommandForNotice('deposit', opts, cmdInteraction, store, now, rng),
        };
      }

      if (modalId === 'withdraw') {
        const opts = new Map<string, string | number | boolean>([['amount', rawInput]]);
        return {
          tab: 'vault',
          notice: runCommandForNotice('withdraw', opts, cmdInteraction, store, now, rng),
        };
      }

      return {
        notice: { ok: false, title: 'Unknown Action', text: 'Unsupported modal action.' },
      };
    },

    render({ state: snap, tab, selection, notice, tabRow, ids }) {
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
                .map(
                  (i) =>
                    `${isOreCode(i.itemCode) ? ORE_LABELS[i.itemCode] : i.itemCode}: ${i.quantity.toString()}`,
                )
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
            .setCustomId(ids.action('mine', '1'))
            .setLabel('Depth 1 (10 Stam)')
            .setStyle(ButtonStyle.Success),
          new ButtonBuilder()
            .setCustomId(ids.action('mine', '2'))
            .setLabel('Depth 2 (18 Stam)')
            .setStyle(ButtonStyle.Primary),
          new ButtonBuilder()
            .setCustomId(ids.action('mine', '3'))
            .setLabel('Depth 3 (28 Stam)')
            .setStyle(ButtonStyle.Danger),
          new ButtonBuilder()
            .setCustomId(ids.action('refresh', '0'))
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
            .setCustomId(ids.action('daily', '0'))
            .setLabel('Claim Daily')
            .setStyle(ButtonStyle.Success),
          new ButtonBuilder()
            .setCustomId(ids.action('refresh', '0'))
            .setLabel('Refresh')
            .setStyle(ButtonStyle.Secondary),
        );

        return { embeds: [embed], components: [tabRow, actionRow] };
      }

      if (tab === 'furnace') {
        const selectedOre = pickDefaultOre(snap, selection);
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
            .setCustomId(ids.select('ore'))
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
            .setCustomId(ids.action('smelt_all', selectedOre))
            .setLabel(`Smelt All (${selectedQty.toString()})`)
            .setStyle(ButtonStyle.Success),
          new ButtonBuilder()
            .setCustomId(ids.action('smelt_modal', selectedOre))
            .setLabel('Smelt Amount...')
            .setStyle(ButtonStyle.Primary),
          new ButtonBuilder()
            .setCustomId(ids.action('refresh', selectedOre))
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
          .setCustomId(ids.action('dep_all', '0'))
          .setLabel('Deposit All')
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId(ids.action('dep_modal', '0'))
          .setLabel('Deposit...')
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId(ids.action('wd_all', '0'))
          .setLabel('Withdraw All')
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId(ids.action('wd_modal', '0'))
          .setLabel('Withdraw...')
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId(ids.action('upgrade', '0'))
          .setLabel(atMaxTier ? 'Max Tier' : `Upgrade (T${snap.vaultTier + 1})`)
          .setStyle(ButtonStyle.Danger)
          .setDisabled(atMaxTier),
      );

      return { embeds: [embed], components: [tabRow, actionRow] };
    },
  });
}

/**
 * Builds the Cinderlode `/panel` plugin powered by `@watispro1/lumenkit`'s `definePanel`.
 */
export function createPanelPlugin(options: PanelPluginOptions) {
  const panel = createCinderlodePanel(options);

  return definePlugin({
    name: 'cinderlode-panel',
    version: '0.2.0',
    guards: [guildOnly()],
    commands: [panel.command],
    components: [...panel.components],
    onLoad(ctx) {
      ctx.logger.info('Cinderlode panel plugin loaded (/panel via LumenKit definePanel).');
    },
    onError(error, info, ctx) {
      ctx.logger.error(`Cinderlode panel error during phase=${info.phase}`, error);
    },
  });
}
