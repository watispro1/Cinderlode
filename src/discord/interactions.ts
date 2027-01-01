import crypto from 'node:crypto';
import {
  type APIInteractionResponse,
  InteractionResponseType,
  InteractionType,
  MessageFlags,
} from 'discord-api-types/v10';
import type { SqliteLedgerStore } from '../storage/sqlite-store.js';
import { type CommandContext, dispatchCommand } from './commands.js';
import { errorReply } from './embeds.js';

export type FollowupSender = (
  applicationId: string,
  interactionToken: string,
  response: APIInteractionResponse,
) => Promise<void>;

export interface InteractionResult {
  readonly status: number;
  readonly body: string;
  readonly deferredWork?: Promise<void>;
}

interface RawOption {
  name?: unknown;
  value?: unknown;
}

interface RawInteraction {
  id?: unknown;
  application_id?: unknown;
  token?: unknown;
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

/**
 * Commands that may scan large tables and should ACK immediately with
 * `DeferredChannelMessageWithSource` (type 5) before editing `@original`.
 */
const DEFERRED_COMMANDS = new Set(['audit-supply']);

function defaultRngInt(max: number): number {
  return crypto.randomInt(0, max);
}

/**
 * Edits the original deferred Discord interaction response via the webhook API.
 */
export async function sendDiscordOriginalEdit(
  applicationId: string,
  interactionToken: string,
  response: APIInteractionResponse,
): Promise<void> {
  const url = `https://discord.com/api/v10/webhooks/${encodeURIComponent(applicationId)}/${encodeURIComponent(interactionToken)}/messages/@original`;
  const data = 'data' in response && response.data ? response.data : {};
  const res = await fetch(url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    console.error(
      `cinderlode deferred follow-up failed: HTTP ${res.status} for app=${applicationId}`,
    );
  }
}

/**
 * Handles a verified Discord HTTP Interaction payload (signature already verified by Go edge sidecar).
 */
export function handleInteraction(
  payload: unknown,
  store: SqliteLedgerStore,
  nowMs: () => number = Date.now,
  rngInt: (max: number) => number = defaultRngInt,
  followupSender: FollowupSender = sendDiscordOriginalEdit,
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
  const applicationId =
    typeof ix.application_id === 'string' && ix.application_id.length > 0
      ? ix.application_id
      : null;
  const interactionToken =
    typeof ix.token === 'string' && ix.token.length > 0 ? ix.token : null;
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

  if (DEFERRED_COMMANDS.has(commandName) && applicationId && interactionToken) {
    const capturedNow = nowMs();
    const deferredWork = new Promise<void>((resolve) => {
      setImmediate(() => {
        let parsedResponse: APIInteractionResponse;
        try {
          const responseJson = dispatchCommand(ctx, store, capturedNow, rngInt);
          parsedResponse = JSON.parse(responseJson) as APIInteractionResponse;
        } catch {
          parsedResponse = errorReply(
            'Internal Error',
            'An unexpected error occurred while processing the deferred command.',
          );
        }
        Promise.resolve(followupSender(applicationId, interactionToken, parsedResponse))
          .catch((err: unknown) => {
            console.error('cinderlode deferred follow-up error:', err);
          })
          .finally(resolve);
      });
    });

    return {
      status: 200,
      body: JSON.stringify({
        type: InteractionResponseType.DeferredChannelMessageWithSource,
        data: { flags: MessageFlags.Ephemeral },
      }),
      deferredWork,
    };
  }

  return {
    status: 200,
    body: dispatchCommand(ctx, store, nowMs(), rngInt),
  };
}
