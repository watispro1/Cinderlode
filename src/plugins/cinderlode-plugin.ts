import {
  type SlashCommandBuilderLike,
  type SlashCommandDefinition,
  createServiceToken,
  definePlugin,
  guildOnly,
  requirePermissions,
} from '@watispro1/lumenkit';
import { PermissionFlagsBits } from 'discord.js';
import { COMMAND_DEFINITIONS } from '../discord/commands.js';
import {
  type GatewaySlashInteraction,
  handleGatewaySlashInteraction,
} from '../discord/gateway-handler.js';
import type { SqliteLedgerStore } from '../storage/sqlite-store.js';

export const LEDGER_STORE_SERVICE = createServiceToken<SqliteLedgerStore>('cinderlode:ledgerStore');

export interface CinderlodePluginOptions {
  readonly store: SqliteLedgerStore;
  readonly nowMs?: () => number;
  readonly rngInt?: (max: number) => number;
}

/**
 * Builds the modular `@watispro1/lumenkit` plugin for Cinderlode's 7-command
 * double-entry economy loop. Can be mounted in `src/gateway.ts` or dropped into
 * any LumenKit host bot (vanilla discord.js, Sapphire, discordx, Necord).
 */
export function createCinderlodePlugin(options: CinderlodePluginOptions) {
  const { store, nowMs, rngInt } = options;

  const commands: SlashCommandDefinition[] = COMMAND_DEFINITIONS.map((def) => {
    const base: SlashCommandDefinition = {
      kind: 'slash',
      name: def.name,
      description: def.description,
      builder: {
        toJSON: () => def,
      } as unknown as SlashCommandBuilderLike,
      ...(def.name === 'audit-supply'
        ? { guards: [requirePermissions(PermissionFlagsBits.ManageGuild)] }
        : {}),
      async execute({ interaction }) {
        await handleGatewaySlashInteraction(
          interaction as unknown as GatewaySlashInteraction,
          store,
          nowMs,
          rngInt,
        );
      },
    };
    return base;
  });

  return definePlugin({
    name: 'cinderlode',
    version: '0.1.0',
    guards: [guildOnly()],
    commands,
    onLoad(ctx) {
      ctx.registerService(LEDGER_STORE_SERVICE, store);
      ctx.logger.info(`Cinderlode plugin loaded (${commands.length} slash commands).`);
    },
    onError(error, info, ctx) {
      ctx.logger.error(`Cinderlode plugin error during phase=${info.phase}`, error);
    },
  });
}
