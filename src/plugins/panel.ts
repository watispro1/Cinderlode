/**
 * `/panel`: a private, in-place control panel over the existing commands.
 *
 * This file is presentation only. Every action goes through `dispatchCommand`,
 * so game rules, idempotency and error messages match the slash commands.
 */
import {
  type ComponentDefinition,
  createCustomIdCodec,
  defineComponent,
} from '@watispro1/lumenkit';
import { type APIEmbed, type APIInteractionResponse, MessageFlags } from 'discord-api-types/v10';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  LabelBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { formatMinor } from '../domain/currency.js';
import { MAX_VAULT_TIER, vaultUpgradeCost } from '../domain/economy.js';
import { ORE_LABELS } from '../domain/mining.js';
import { isOreCode } from '../domain/smelting.js';
import { type CommandContext, dispatchCommand } from '../discord/commands.js';
import { COLORS, embedReply } from '../discord/embeds.js';
import { collectPixelAttachments } from '../discord/gateway-handler.js';
import type { SqliteLedgerStore } from '../storage/sqlite-store.js';

export const panelCodec = createCustomIdCodec('cl-panel', {
  owner: 'string',
  op: 'string',
});

export type PanelTab = 'mine' | 'satchel' | 'furnace' | 'vault';

const TABS: readonly { tab: PanelTab; label: string }[] = [
  { tab: 'mine', label: 'Mine' },
  { tab: 'satchel', label: 'Satchel' },
  { tab: 'furnace', label: 'Furnace' },
  { tab: 'vault', label: 'Vault' },
];

export interface PanelDeps {
  readonly store: SqliteLedgerStore;
  readonly clock: () => number;
  readonly rng: (max: number) => number;
}

interface Who {
  readonly guildId: string;
  readonly userId: string;
}

/** Runs an existing command and returns its result embeds. */
function run(
  deps: PanelDeps,
  who: Who,
  interactionId: string,
  commandName: string,
  options: Record<string, string | number> = {},
): APIEmbed[] {
  const ctx: CommandContext = {
    interactionId,
    guildId: who.guildId,
    userId: who.userId,
    permissions: undefined,
    commandName,
    options: new Map(Object.entries(options)),
  };
  const raw = JSON.parse(
    dispatchCommand(ctx, deps.store, deps.clock(), deps.rng),
  ) as APIInteractionResponse;
  return 'data' in raw && raw.data && 'embeds' in raw.data ? (raw.data.embeds ?? []) : [];
}

function button(
  owner: string,
  op: string,
  label: string,
  style: ButtonStyle = ButtonStyle.Secondary,
): ButtonBuilder {
  return new ButtonBuilder()
    .setCustomId(panelCodec.build({ owner, op }))
    .setLabel(label)
    .setStyle(style);
}

function row<T extends ButtonBuilder | StringSelectMenuBuilder>(...items: T[]): ActionRowBuilder<T> {
  return new ActionRowBuilder<T>().addComponents(...items);
}

function page(title: string, description: string, thumbnail: string): APIEmbed[] {
  const reply = embedReply({
    ephemeral: true,
    color: COLORS.obsidian,
    title,
    description,
    thumbnailUrl: `attachment://${thumbnail}`,
  });
  return 'data' in reply && reply.data && 'embeds' in reply.data ? (reply.data.embeds ?? []) : [];
}

/**
 * Renders a tab from current database state. `result` is the embed of the action
 * just performed, shown under the page. `ore` is the furnace selection.
 */
export function renderPanel(
  deps: PanelDeps,
  who: Who,
  interactionId: string,
  tab: PanelTab,
  result: APIEmbed[] = [],
  ore?: string,
) {
  const owner = who.userId;
  const snap = deps.store.getUserSnapshot(who.guildId, owner, deps.clock());
  const rows: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] = [
    row(
      ...TABS.map((t) =>
        button(
          owner,
          `tab-${t.tab}`,
          t.label,
          t.tab === tab ? ButtonStyle.Primary : ButtonStyle.Secondary,
        ),
      ),
    ),
  ];
  let embeds: APIEmbed[];

  if (tab === 'mine') {
    embeds = page(
      'Mine Shaft',
      `Vein Stamina **${snap.stamina}/100** · Pickaxe Heat **${snap.heat}%**\nWallet **${formatMinor('SHD', snap.shdWallet)}**`,
      'anim_mining_vein.gif',
    );
    rows.push(row(...[1, 2, 3].map((d) => button(owner, `mine-${d}`, `Mine Depth ${d}`))));
  } else if (tab === 'satchel') {
    embeds = run(deps, who, interactionId, 'inventory');
  } else if (tab === 'vault') {
    embeds = run(deps, who, interactionId, 'vault');
    const maxed = snap.vaultTier >= MAX_VAULT_TIER;
    rows.push(
      row(
        button(owner, 'ask-deposit', 'Deposit'),
        button(owner, 'ask-withdraw', 'Withdraw'),
        button(
          owner,
          'upgrade',
          maxed
            ? 'Max Tier'
            : `Upgrade (${formatMinor('SHD', vaultUpgradeCost(snap.vaultTier + 1))})`,
          ButtonStyle.Danger,
        ).setDisabled(maxed),
      ),
    );
  } else {
    const held = snap.inventory.filter((i) => i.quantity > 0n && isOreCode(i.itemCode));
    const selected = held.find((i) => i.itemCode === ore);
    embeds = page(
      'Furnace',
      held.length === 0
        ? 'No raw ore to smelt. Mine some first.'
        : selected && isOreCode(selected.itemCode)
          ? `Selected **${ORE_LABELS[selected.itemCode]}** (you hold \`${selected.quantity}\`).`
          : 'Pick an ore to smelt.',
      'anim_smelter_furnace.gif',
    );
    if (held.length > 0) {
      rows.push(
        row(
          new StringSelectMenuBuilder()
            .setCustomId(panelCodec.build({ owner, op: 'ore' }))
            .setPlaceholder('Choose ore')
            .addOptions(
              held.map((i) => ({
                label: `${isOreCode(i.itemCode) ? ORE_LABELS[i.itemCode] : i.itemCode} (${i.quantity})`,
                value: i.itemCode,
                default: i.itemCode === selected?.itemCode,
              })),
            ),
        ),
      );
    }
    if (selected) {
      rows.push(
        row(
          button(owner, `all-${selected.itemCode}`, 'Smelt All'),
          button(owner, `ask-smelt-${selected.itemCode}`, 'Enter Amount'),
        ),
      );
    }
  }

  const allEmbeds = [...embeds, ...result];
  return {
    embeds: allEmbeds,
    components: rows,
    files: collectPixelAttachments(allEmbeds),
  };
}

function amountModal(owner: string, op: string, title: string, label: string): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(panelCodec.build({ owner, op }))
    .setTitle(title)
    .addLabelComponents(
      new LabelBuilder()
        .setLabel(label)
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId('value')
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('A number, or "all"')
            .setMaxLength(20)
            .setRequired(true),
        ),
    );
}

const NOT_YOURS = {
  content: 'That panel belongs to someone else. Run `/panel` to open your own.',
  flags: MessageFlags.Ephemeral,
} as const;

export function createPanelComponents(deps: PanelDeps): ComponentDefinition[] {
  /** The acting user, or null (after replying) if they do not own the panel. */
  async function ownerOf(
    interaction: {
      guildId: string | null;
      user: { id: string };
      reply(payload: typeof NOT_YOURS): Promise<unknown>;
    },
    owner: string,
  ): Promise<Who | null> {
    if (!interaction.guildId || interaction.user.id !== owner) {
      await interaction.reply(NOT_YOURS);
      return null;
    }
    return { guildId: interaction.guildId, userId: owner };
  }

  const buttons = defineComponent({
    kind: 'button',
    customId: panelCodec,
    async execute({ interaction, params }) {
      const who = await ownerOf(interaction, params.owner);
      if (!who) return;
      const { op } = params;
      const id = interaction.id;
      const show = (tab: PanelTab, result?: APIEmbed[], ore?: string) =>
        interaction.update({
          ...renderPanel(deps, who, id, tab, result, ore),
          attachments: [],
        });

      if (op === 'ask-deposit') {
        await interaction.showModal(amountModal(who.userId, 'deposit', 'Deposit', 'Amount of SHD'));
      } else if (op === 'ask-withdraw') {
        await interaction.showModal(amountModal(who.userId, 'withdraw', 'Withdraw', 'Amount of SHD'));
      } else if (op.startsWith('ask-smelt-')) {
        const ore = op.slice('ask-smelt-'.length);
        await interaction.showModal(amountModal(who.userId, `smelt-${ore}`, 'Smelt', 'Ore units'));
      } else if (op.startsWith('mine-')) {
        await show('mine', run(deps, who, id, 'mine', { depth: Number(op.slice(5)) }));
      } else if (op.startsWith('all-')) {
        const ore = op.slice(4);
        await show('furnace', run(deps, who, id, 'smelt', { ore, quantity: 'all' }), ore);
      } else if (op === 'upgrade') {
        await show('vault', run(deps, who, id, 'vault', { action: 'upgrade' }));
      } else {
        const tab = TABS.find((t) => `tab-${t.tab}` === op)?.tab ?? 'mine';
        await show(tab);
      }
    },
  });

  const oreSelect = defineComponent({
    kind: 'stringSelect',
    customId: panelCodec,
    async execute({ interaction, params }) {
      const who = await ownerOf(interaction, params.owner);
      if (!who) return;
      await interaction.update({
        ...renderPanel(deps, who, interaction.id, 'furnace', [], interaction.values[0]),
        attachments: [],
      });
    },
  });

  const amounts = defineComponent({
    kind: 'modal',
    customId: panelCodec,
    async execute({ interaction, params }) {
      const who = await ownerOf(interaction, params.owner);
      if (!who || !interaction.isFromMessage()) return;
      const { op } = params;
      const id = interaction.id;
      const value = interaction.fields.getTextInputValue('value');
      let tab: PanelTab = 'vault';
      let ore: string | undefined;
      let result: APIEmbed[];
      if (op.startsWith('smelt-')) {
        tab = 'furnace';
        ore = op.slice('smelt-'.length);
        result = run(deps, who, id, 'smelt', { ore, quantity: value });
      } else {
        result = run(deps, who, id, op === 'withdraw' ? 'withdraw' : 'deposit', { amount: value });
      }
      await interaction.update({
        ...renderPanel(deps, who, id, tab, result, ore),
        attachments: [],
      });
    },
  });

  return [buttons, oreSelect, amounts] as unknown as ComponentDefinition[];
}
