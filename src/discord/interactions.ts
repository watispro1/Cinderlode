import crypto from 'node:crypto';
import {
  InteractionResponseType,
  InteractionType,
} from 'discord-api-types/v10';
import type { SqliteLedgerStore } from '../storage/sqlite-store.js';
import { type CommandContext, dispatchCommand } from './commands.js';
import { errorReply } from './embeds.js';

export interface InteractionResult {
  readonly status: number;
  readonly body: string;
}

interface RawOption {
  name?: unknown;
  value?: unknown;
}

interface RawInteraction {
  id?: unknown;
  type?: unknown;
  guild_id?: unknown;
  member?: {
    user?: { id?: unknown };
    permissions?: unknown;
  };
  user?: { id?: unknown };
  data?: {
    name?: unknown;
    options?: unknown;
  };
}

function defaultRngInt(max: number): number {
  return crypto.randomInt(0, max);
}

/**
 * Handles a verified Discord HTTP Interaction payload (signature already verified by Go edge sidecar).
 */
export function handleInteraction(
  payload: unknown,
  store: SqliteLedgerStore,
  nowMs: () => number = Date.now,
  rngInt: (max: number) => number = defaultRngInt,
): InteractionResult {
  if (!payload || typeof payload !== 'object') {
    return { status: 400, body: JSON.stringify({ error: 'invalid interaction payload' }) };
  }
  const ix = payload as RawInteraction;

  if (ix.type === InteractionType.Ping) {
    return {
      status: 200,
      body: JSON.stringify({ type: InteractionResponseType.Pong }),
    };
  }

  if (ix.type !== InteractionType.ApplicationCommand) {
    return { status: 400, body: JSON.stringify({ error: 'unsupported interaction type' }) };
  }

  const interactionId = typeof ix.id === 'string' && ix.id.length > 0 ? ix.id : null;
  const guildId = typeof ix.guild_id === 'string' && ix.guild_id.length > 0 ? ix.guild_id : null;
  const userId =
    typeof ix.member?.user?.id === 'string' && ix.member.user.id.length > 0
      ? ix.member.user.id
      : typeof ix.user?.id === 'string' && ix.user.id.length > 0
        ? ix.user.id
        : null;
  const commandName =
    typeof ix.data?.name === 'string' && ix.data.name.length > 0 ? ix.data.name : null;

  if (!interactionId || !userId || !commandName) {
    return { status: 400, body: JSON.stringify({ error: 'missing interaction fields' }) };
  }
  if (!guildId) {
    return {
      status: 200,
      body: JSON.stringify(
        errorReply('Guild Only', 'Cinderlode commands must be run inside a Discord server.'),
      ),
    };
  }

  const options = new Map<string, string | number | boolean>();
  if (Array.isArray(ix.data?.options)) {
    for (const raw of ix.data.options as RawOption[]) {
      if (
        typeof raw?.name === 'string' &&
        (typeof raw.value === 'string' ||
          typeof raw.value === 'number' ||
          typeof raw.value === 'boolean')
      ) {
        options.set(raw.name, raw.value);
      }
    }
  }

  const ctx: CommandContext = {
    interactionId,
    guildId,
    userId,
    permissions: typeof ix.member?.permissions === 'string' ? ix.member.permissions : undefined,
    commandName,
    options,
  };

  return {
    status: 200,
    body: dispatchCommand(ctx, store, nowMs(), rngInt),
  };
}
