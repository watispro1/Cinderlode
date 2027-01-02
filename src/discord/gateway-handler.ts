import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  type APIEmbed,
  type APIInteractionResponse,
  ApplicationCommandOptionType,
  MessageFlags,
} from 'discord-api-types/v10';
import { hasManageServerPerm } from '../domain/economy.js';
import type { SqliteLedgerStore } from '../storage/sqlite-store.js';
import {
  COMMAND_DEFINITIONS,
  type CommandContext,
  dispatchCommand,
  formatAuditSupplyReply,
} from './commands.js';
import { errorReply } from './embeds.js';

const PIXEL_ASSET_DIR = path.resolve(process.cwd(), 'assets', 'pixel');
const SAFE_FILENAME_RE = /^[a-z0-9_.-]+\.(?:gif|png)$/i;

export interface PixelAttachment {
  readonly attachment: string;
  readonly name: string;
}

/**
 * Scans embed `thumbnail.url` and `image.url` for `attachment://<file>` references
 * and resolves existing pixel assets from `assets/pixel/` safely (no path traversal).
 */
export function collectPixelAttachments(embeds: readonly APIEmbed[] | undefined): PixelAttachment[] {
  if (!embeds || embeds.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const files: PixelAttachment[] = [];
  for (const embed of embeds) {
    const urls = [embed.thumbnail?.url, embed.image?.url];
    for (const url of urls) {
      if (!url || !url.startsWith('attachment://')) continue;
      const name = url.slice('attachment://'.length);
      if (seen.has(name) || !SAFE_FILENAME_RE.test(name)) continue;
      const fullPath = path.join(PIXEL_ASSET_DIR, name);
      if (fs.existsSync(fullPath)) {
        seen.add(name);
        files.push({ attachment: fullPath, name });
      }
    }
  }
  return files;
}

export interface GatewayOption {
  readonly name: string;
  readonly value?: string | number | boolean;
}

export interface GatewayOptionsResolver {
  readonly data?: readonly GatewayOption[];
  getString?(name: string): string | null;
  getInteger?(name: string): number | null;
  getNumber?(name: string): number | null;
  getBoolean?(name: string): boolean | null;
  getUser?(name: string): { readonly id: string } | null;
}

/**
 * Minimal structural subset of `discord.js`'s `ChatInputCommandInteraction`
 * (also compatible with `@watispro1/lumenkit/testing`'s `createMockSlashInteraction`).
 */
export interface GatewaySlashInteraction {
  readonly id: string;
  readonly guildId: string | null;
  readonly user: { readonly id: string };
  readonly memberPermissions: { readonly bitfield: bigint } | null;
  readonly commandName: string;
  readonly options: GatewayOptionsResolver;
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

function extractOptionsMap(
  commandName: string,
  resolver: GatewayOptionsResolver,
): Map<string, string | number | boolean> {
  const options = new Map<string, string | number | boolean>();
  if (Array.isArray(resolver.data)) {
    for (const opt of resolver.data) {
      if (
        typeof opt.value === 'string' ||
        typeof opt.value === 'number' ||
        typeof opt.value === 'boolean'
      ) {
        options.set(opt.name, opt.value);
      }
    }
    return options;
  }

  // Fallback for option resolvers without `.data` (such as @watispro1/lumenkit/testing mocks)
  const def = COMMAND_DEFINITIONS.find((c) => c.name === commandName);
  for (const optDef of def?.options ?? []) {
    if (optDef.type === ApplicationCommandOptionType.User) {
      const userObj = resolver.getUser?.(optDef.name);
      const userId = userObj?.id ?? resolver.getString?.(optDef.name);
      if (userId) options.set(optDef.name, userId);
    } else if (optDef.type === ApplicationCommandOptionType.String) {
      const v = resolver.getString?.(optDef.name);
      if (v !== null && v !== undefined) options.set(optDef.name, v);
    } else if (optDef.type === ApplicationCommandOptionType.Integer) {
      const v = resolver.getInteger?.(optDef.name);
      if (v !== null && v !== undefined) options.set(optDef.name, v);
    } else if (optDef.type === ApplicationCommandOptionType.Number) {
      const v = resolver.getNumber?.(optDef.name);
      if (v !== null && v !== undefined) options.set(optDef.name, v);
    } else if (optDef.type === ApplicationCommandOptionType.Boolean) {
      const v = resolver.getBoolean?.(optDef.name);
      if (v !== null && v !== undefined) options.set(optDef.name, v);
    }
  }
  return options;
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
  extraComponents?: readonly unknown[],
): Promise<void> {
  try {
    if (!interaction.guildId) {
      const dmErr = extractReplyPayload(
        errorReply('Guild Only', 'Cinderlode commands must be run inside a Discord server.'),
      );
      await interaction.reply(dmErr as Record<string, unknown>);
      return;
    }

    const options = extractOptionsMap(interaction.commandName, interaction.options);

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
      commandName: interaction.commandName,
      options,
    };

    if (DEFERRED_COMMANDS.has(interaction.commandName)) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      let response: APIInteractionResponse;
      if (interaction.commandName === 'audit-supply') {
        if (!hasManageServerPerm(ctx.permissions)) {
          response = errorReply(
            'Permission Denied',
            'Requires `Manage Server` permission (no Administrator needed).',
          );
        } else {
          const report = await store.auditGuildAsync(ctx.guildId);
          response = formatAuditSupplyReply(report);
        }
      } else {
        const rawJson = dispatchCommand(ctx, store, nowMs(), rngInt);
        response = JSON.parse(rawJson) as APIInteractionResponse;
      }
      const payload = extractReplyPayload(response);
      const files = collectPixelAttachments(payload.embeds);
      // editReply does not accept `flags` on an already-deferred ephemeral message
      const editPayload: Record<string, unknown> = {};
      if (payload.content !== undefined) editPayload['content'] = payload.content;
      if (payload.embeds !== undefined) editPayload['embeds'] = payload.embeds;
      if (files.length > 0) editPayload['files'] = files;
      await interaction.editReply(editPayload);
      return;
    }

    const rawJson = dispatchCommand(ctx, store, nowMs(), rngInt);
    const payload = extractReplyPayload(JSON.parse(rawJson) as APIInteractionResponse);
    const files = collectPixelAttachments(payload.embeds);
    const replyPayload: Record<string, unknown> = { ...(payload as Record<string, unknown>) };
    if (extraComponents && extraComponents.length > 0) {
      replyPayload['components'] = extraComponents;
    }
    if (files.length > 0) {
      replyPayload['files'] = files;
    }
    await interaction.reply(replyPayload);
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
