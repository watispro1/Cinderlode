import crypto from 'node:crypto';
import {
  type APIEmbed,
  type APIInteractionResponse,
  MessageFlags,
} from 'discord-api-types/v10';
import type { SqliteLedgerStore } from '../storage/sqlite-store.js';
import { type CommandContext, dispatchCommand } from './commands.js';
import { errorReply } from './embeds.js';

export interface GatewayOption {
  readonly name: string;
  readonly value?: string | number | boolean;
}

/**
 * Minimal structural subset of `discord.js`'s `ChatInputCommandInteraction`
 * so the adapter stays decoupled and directly unit-testable.
 */
export interface GatewaySlashInteraction {
  readonly id: string;
  readonly guildId: string | null;
  readonly user: { readonly id: string };
  readonly memberPermissions: { readonly bitfield: bigint } | null;
  readonly commandName: string;
  readonly options: { readonly data: readonly GatewayOption[] };
  readonly deferred: boolean;
  readonly replied: boolean;
  deferReply(options?: { flags?: number }): Promise<unknown>;
  reply(options: Record<string, unknown>): Promise<unknown>;
  editReply(options: Record<string, unknown>): Promise<unknown>;
  followUp(options: Record<string, unknown>): Promise<unknown>;
}

const DEFERRED_COMMANDS = new Set(['audit-supply']);

function defaultRngInt(max: number): number {
  return crypto.randomInt(0, max);
}

interface ParsedReplyData {
  content?: string;
  embeds?: APIEmbed[];
  flags?: number;
}

function extractReplyPayload(response: APIInteractionResponse): ParsedReplyData {
  if ('data' in response && response.data && typeof response.data === 'object') {
    const d = response.data as ParsedReplyData;
    const out: ParsedReplyData = {};
    if (d.content !== undefined) out.content = d.content;
    if (d.embeds !== undefined) out.embeds = d.embeds;
    if (d.flags !== undefined) out.flags = d.flags;
    return out;
  }
  return {};
}

/**
 * Routes a `discord.js` ChatInputCommandInteraction through Cinderlode's
 * transport-agnostic `dispatchCommand` and SQLite double-entry ledger.
 */
export async function handleGatewaySlashInteraction(
  interaction: GatewaySlashInteraction,
  store: SqliteLedgerStore,
  nowMs: () => number = Date.now,
  rngInt: (max: number) => number = defaultRngInt,
): Promise<void> {
  try {
    if (!interaction.guildId) {
      const dmErr = extractReplyPayload(
        errorReply('Guild Only', 'Cinderlode commands must be run inside a Discord server.'),
      );
      await interaction.reply(dmErr as Record<string, unknown>);
      return;
    }

    const options = new Map<string, string | number | boolean>();
    for (const opt of interaction.options.data) {
      if (
        typeof opt.value === 'string' ||
        typeof opt.value === 'number' ||
        typeof opt.value === 'boolean'
      ) {
        options.set(opt.name, opt.value);
      }
    }

    const ctx: CommandContext = {
      interactionId: interaction.id,
      guildId: interaction.guildId,
      userId: interaction.user.id,
      permissions: interaction.memberPermissions
        ? interaction.memberPermissions.bitfield.toString()
        : undefined,
      commandName: interaction.commandName,
      options,
    };

    if (DEFERRED_COMMANDS.has(interaction.commandName)) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const rawJson = dispatchCommand(ctx, store, nowMs(), rngInt);
      const payload = extractReplyPayload(JSON.parse(rawJson) as APIInteractionResponse);
      // editReply does not accept `flags` on an already-deferred ephemeral message
      const editPayload: Record<string, unknown> = {};
      if (payload.content !== undefined) editPayload['content'] = payload.content;
      if (payload.embeds !== undefined) editPayload['embeds'] = payload.embeds;
      await interaction.editReply(editPayload);
      return;
    }

    const rawJson = dispatchCommand(ctx, store, nowMs(), rngInt);
    const payload = extractReplyPayload(JSON.parse(rawJson) as APIInteractionResponse);
    await interaction.reply(payload as Record<string, unknown>);
  } catch (err) {
    console.error('cinderlode gateway interaction error:', err);
    const fallback = extractReplyPayload(
      errorReply('Internal Error', 'An unexpected error occurred while processing the command.'),
    );
    try {
      if (interaction.deferred && !interaction.replied) {
        await interaction.editReply({ embeds: fallback.embeds });
      } else if (interaction.replied) {
        await interaction.followUp(fallback as Record<string, unknown>);
      } else {
        await interaction.reply(fallback as Record<string, unknown>);
      }
    } catch (replyErr) {
      console.error('cinderlode gateway error-reply failed:', replyErr);
    }
  }
}
