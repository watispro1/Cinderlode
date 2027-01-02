import crypto from 'node:crypto';
import {
  type SlashCommandBuilderLike,
  type SlashCommandDefinition,
  cooldown,
  createCustomIdCodec,
  createServiceToken,
  defineComponent,
  definePlugin,
  guildOnly,
  requirePermissions,
} from '@watispro1/lumenkit';
import { type APIInteractionResponse, MessageFlags } from 'discord-api-types/v10';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  PermissionFlagsBits,
} from 'discord.js';
import {
  COMMAND_DEFINITIONS,
  type CommandContext,
  dispatchCommand,
} from '../discord/commands.js';
import {
  type GatewaySlashInteraction,
  collectPixelAttachments,
  handleGatewaySlashInteraction,
} from '../discord/gateway-handler.js';
import type { SqliteLedgerStore } from '../storage/sqlite-store.js';

export const LEDGER_STORE_SERVICE = createServiceToken<SqliteLedgerStore>('cinderlode:ledgerStore');

/** Per-guild cooldown for `/audit-supply` to prevent repeated full-ledger scans. */
export const AUDIT_SUPPLY_COOLDOWN_MS = 30_000;

/**
 * Typed LumenKit customId codec for Cinderlode quick-action buttons
 * (`lk:cl-action:v1:<action>:<depth>:<target>`).
 */
export const cinderlodeButtonCodec = createCustomIdCodec('cl-action', {
  action: 'string',
  depth: 'number',
  target: 'string',
});

export interface CinderlodePluginOptions {
  readonly store: SqliteLedgerStore;
  readonly nowMs?: () => number;
  readonly rngInt?: (max: number) => number;
}

function buildActionComponents(
  commandName: string,
  depth: number,
  targetUserId = '',
): ActionRowBuilder<ButtonBuilder>[] | undefined {
  if (commandName === 'mine') {
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(cinderlodeButtonCodec.build({ action: 'mine', depth, target: '' }))
        .setLabel(`Mine Depth ${depth} Again`)
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(cinderlodeButtonCodec.build({ action: 'inventory', depth: 0, target: '' }))
        .setLabel('Satchel')
        .setStyle(ButtonStyle.Secondary),
    );
    return [row];
  }
  if (commandName === 'balance') {
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(
          cinderlodeButtonCodec.build({ action: 'balance', depth: 0, target: targetUserId }),
        )
        .setLabel('Refresh Balance')
        .setStyle(ButtonStyle.Secondary),
    );
    return [row];
  }
  return undefined;
}

/**
 * Builds the modular `@watispro1/lumenkit` plugin for Cinderlode's double-entry economy.
 * Can be mounted in `src/gateway.ts` or dropped into any LumenKit host bot
 * (vanilla discord.js, Sapphire, discordx, Necord).
 */
export function createCinderlodePlugin(options: CinderlodePluginOptions) {
  const { store, nowMs, rngInt } = options;
  const clock = nowMs ?? Date.now;
  const rng = rngInt ?? ((max: number) => crypto.randomInt(0, max));

  const commands: SlashCommandDefinition[] = COMMAND_DEFINITIONS.map((def) => {
    const base: SlashCommandDefinition = {
      kind: 'slash',
      name: def.name,
      description: def.description,
      builder: {
        toJSON: () => def,
      } as unknown as SlashCommandBuilderLike,
      ...(def.name === 'audit-supply'
        ? {
            guards: [
              requirePermissions(PermissionFlagsBits.ManageGuild),
              cooldown({
                durationMs: AUDIT_SUPPLY_COOLDOWN_MS,
                scope: 'guild',
                now: clock,
              }),
            ],
          }
        : {}),
      async execute({ interaction }) {
        const depthRaw =
          def.name === 'mine' && typeof interaction.options?.getInteger === 'function'
            ? interaction.options.getInteger('depth')
            : null;
        const depth = typeof depthRaw === 'number' && depthRaw >= 1 && depthRaw <= 3 ? depthRaw : 1;

        let targetUserId = '';
        if (def.name === 'balance') {
          const userOpt =
            typeof interaction.options?.getUser === 'function'
              ? interaction.options.getUser('user')
              : null;
          const strOpt =
            !userOpt && typeof interaction.options?.getString === 'function'
              ? interaction.options.getString('user')
              : null;
          targetUserId = userOpt?.id ?? strOpt ?? '';
        }

        const extraComponents = buildActionComponents(def.name, depth, targetUserId);
        await handleGatewaySlashInteraction(
          interaction as unknown as GatewaySlashInteraction,
          store,
          clock,
          rng,
          extraComponents,
        );
      },
    };
    return base;
  });

  const actionButton = defineComponent({
    kind: 'button',
    customId: cinderlodeButtonCodec,
    async execute({ interaction, params }) {
      if (!interaction.guildId) {
        await interaction.reply({
          content: 'Cinderlode buttons must be used inside a Discord server.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const opts = new Map<string, string | number | boolean>();
      let cmdName: string;
      let targetUserId = '';
      if (params.action === 'mine') {
        cmdName = 'mine';
        opts.set('depth', params.depth >= 1 && params.depth <= 3 ? params.depth : 1);
      } else if (params.action === 'inventory') {
        cmdName = 'inventory';
      } else {
        cmdName = 'balance';
        if (params.target.length > 0) {
          targetUserId = params.target;
          opts.set('user', targetUserId);
        }
      }

      const interactionId =
        typeof interaction.id === 'string' && interaction.id.length > 0
          ? interaction.id
          : crypto.randomUUID();

      const ctx: CommandContext = {
        interactionId,
        guildId: interaction.guildId,
        userId: interaction.user.id,
        permissions: interaction.memberPermissions
          ? interaction.memberPermissions.bitfield.toString()
          : undefined,
        commandName: cmdName,
        options: opts,
      };

      const raw = JSON.parse(dispatchCommand(ctx, store, clock(), rng)) as APIInteractionResponse;
      const data = 'data' in raw && raw.data ? (raw.data as Record<string, unknown>) : {};
      const embeds = Array.isArray(data['embeds'])
        ? (data['embeds'] as import('discord-api-types/v10').APIEmbed[])
        : undefined;
      const files = collectPixelAttachments(embeds);
      const components = buildActionComponents(
        cmdName,
        params.depth >= 1 ? params.depth : 1,
        targetUserId,
      );
      await interaction.reply({
        ...data,
        ...(components ? { components } : {}),
        ...(files.length > 0 ? { files } : {}),
      });
    },
  });

  return definePlugin({
    name: 'cinderlode',
    version: '0.2.0',
    guards: [guildOnly()],
    commands,
    components: [actionButton],
    onLoad(ctx) {
      ctx.registerService(LEDGER_STORE_SERVICE, store);
      ctx.logger.info(
        `Cinderlode plugin loaded (${commands.length} slash commands, 1 typed button component).`,
      );
    },
    onError(error, info, ctx) {
      ctx.logger.error(`Cinderlode plugin error during phase=${info.phase}`, error);
    },
  });
}
