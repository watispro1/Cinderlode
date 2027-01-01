import {
  type APIInteractionResponse,
  ApplicationCommandOptionType,
  ApplicationCommandType,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
} from 'discord-api-types/v10';
import { type Currency, formatMinor, parseAmountToMinor } from '../domain/currency.js';
import {
  TRANSFER_FEE_BPS,
  TRANSFER_MIN_FEE_MINOR,
  hasManageServerPerm,
} from '../domain/economy.js';
import { EconError, StoreError } from '../domain/errors.js';
import {
  type CurrencyAuditReport,
  type SqliteLedgerStore,
} from '../storage/sqlite-store.js';
import { COLORS, embedReply, errorReply } from './embeds.js';

export const COMMAND_DEFINITIONS: readonly RESTPostAPIChatInputApplicationCommandsJSONBody[] = [
  {
    name: 'balance',
    type: ApplicationCommandType.ChatInput,
    description: 'View Shard wallet, bank vault, Bullion, and ore inventory.',
    options: [
      {
        name: 'user',
        type: ApplicationCommandOptionType.User,
        description: 'Optional player to inspect (public reply).',
        required: false,
      },
    ],
  },
  {
    name: 'daily',
    type: ApplicationCommandType.ChatInput,
    description: 'Claim your rolling 24-hour Shard stipend with streak bonus.',
  },
  {
    name: 'mine',
    type: ApplicationCommandType.ChatInput,
    description: 'Extract raw ore and Shards from the subterranean vein.',
    options: [
      {
        name: 'depth',
        type: ApplicationCommandOptionType.Integer,
        description: 'Vein depth (1 = shallow, 2 = deep, 3 = core).',
        required: false,
        min_value: 1,
        max_value: 3,
      },
    ],
  },
  {
    name: 'deposit',
    type: ApplicationCommandOptionType.Subcommand > 0 ? ApplicationCommandType.ChatInput : ApplicationCommandType.ChatInput,
    description: 'Move Shards from your wallet into your protected bank vault.',
    options: [
      {
        name: 'amount',
        type: ApplicationCommandOptionType.String,
        description: 'Amount of SHD (e.g. 25.00) or "all".',
        required: true,
      },
    ],
  },
  {
    name: 'withdraw',
    type: ApplicationCommandType.ChatInput,
    description: 'Move Shards from your bank vault back into your wallet.',
    options: [
      {
        name: 'amount',
        type: ApplicationCommandOptionType.String,
        description: 'Amount of SHD (e.g. 25.00) or "all".',
        required: true,
      },
    ],
  },
  {
    name: 'transfer',
    type: ApplicationCommandType.ChatInput,
    description: 'Atomically transfer Shards or Bullion to another player.',
    options: [
      {
        name: 'user',
        type: ApplicationCommandOptionType.User,
        description: 'Recipient player.',
        required: true,
      },
      {
        name: 'currency',
        type: ApplicationCommandOptionType.String,
        description: 'Currency to transfer.',
        required: true,
        choices: [
          { name: 'Shards (SHD)', value: 'SHD' },
          { name: 'Bullion (BLN)', value: 'BLN' },
        ],
      },
      {
        name: 'amount',
        type: ApplicationCommandOptionType.String,
        description: 'Amount to transfer (e.g. 10.50).',
        required: true,
      },
    ],
  },
  {
    name: 'audit-supply',
    type: ApplicationCommandType.ChatInput,
    description: 'Verify live double-entry supply conservation (Manage Server only).',
    default_member_permissions: '32', // Manage Server (0x20), zero Administrator
  },
];

export interface CommandContext {
  readonly interactionId: string;
  readonly guildId: string;
  readonly userId: string;
  readonly permissions: string | undefined;
  readonly commandName: string;
  readonly options: ReadonlyMap<string, string | number | boolean>;
}

const MUTATING_COMMANDS = new Set(['daily', 'mine', 'deposit', 'withdraw', 'transfer']);

function parseCurrency(raw: string | number | boolean | undefined): Currency {
  const s = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (s === 'SHD' || s === 'BLN') {
    return s;
  }
  throw new EconError('InvalidInput', 'Currency must be SHD or BLN.');
}

function parseAmountOrAll(raw: string | number | boolean | undefined): bigint | 'all' {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'all') {
    return 'all';
  }
  return parseAmountToMinor(s, 'SHD');
}

function formatError(err: unknown): APIInteractionResponse {
  if (err instanceof EconError) {
    return errorReply(`Action Blocked (${err.code})`, err.message);
  }
  if (err instanceof StoreError) {
    return errorReply(`Ledger Error (${err.code})`, err.message);
  }
  return errorReply('Internal Error', 'An unexpected error occurred while processing the command.');
}

function executeCommand(
  ctx: CommandContext,
  store: SqliteLedgerStore,
  nowMs: number,
  rngInt: (max: number) => number,
): APIInteractionResponse {
  switch (ctx.commandName) {
    case 'balance': {
      const targetOpt = ctx.options.get('user');
      const targetId = typeof targetOpt === 'string' && targetOpt.length > 0 ? targetOpt : ctx.userId;
      const isSelf = targetId === ctx.userId;
      const snap = store.getUserSnapshot(ctx.guildId, targetId, nowMs);
      const oreSummary =
        snap.inventory.length === 0
          ? 'None'
          : snap.inventory.map((i) => `${i.itemCode}: ${i.quantity.toString()}`).join(' · ');

      return embedReply({
        ephemeral: isSelf,
        color: COLORS.obsidian,
        title: isSelf ? 'Vault & Ledger Balance' : `Ledger Balance — <@${targetId}>`,
        description: `Vault Tier **${snap.vaultTier}** · Capacity **${formatMinor('SHD', snap.vaultCap)}**`,
        fields: [
          { name: 'Shard Wallet', value: formatMinor('SHD', snap.shdWallet), inline: true },
          { name: 'Bank Vault', value: formatMinor('SHD', snap.shdBank), inline: true },
          { name: 'Bullion', value: formatMinor('BLN', snap.blnWallet), inline: true },
          { name: 'Escrow', value: `${formatMinor('SHD', snap.shdEscrow)} · ${formatMinor('BLN', snap.blnEscrow)}`, inline: false },
          { name: 'Raw Ore', value: oreSummary, inline: false },
        ],
      });
    }

    case 'daily': {
      const out = store.claimDailyAtomic(ctx.guildId, ctx.userId, ctx.interactionId, nowMs);
      const bonusPct = Math.floor(out.bonusBps / 100);
      return embedReply({
        ephemeral: true,
        color: COLORS.copper,
        title: 'Daily Stipend Claimed',
        description: `Minted **${formatMinor('SHD', out.rewardMinor)}** (Streak Day **${out.newStreak}**, +${bonusPct}%).`,
        fields: [{ name: 'Wallet Balance', value: formatMinor('SHD', out.newWallet), inline: true }],
      });
    }

    case 'mine': {
      const depthOpt = ctx.options.get('depth');
      const depth = typeof depthOpt === 'number' ? depthOpt : 1;
      const out = store.mineAtomic(ctx.guildId, ctx.userId, depth, ctx.interactionId, nowMs, rngInt(100));
      const heatNote = out.overheatedAfter ? ' (OVERHEATED — cool down before next swing)' : '';
      return embedReply({
        ephemeral: false,
        color: COLORS.copper,
        title: `Vein Extraction — Depth ${out.depth}`,
        description: `Extracted **${out.oreQty.toString()}× ${out.oreLabel}** and **${formatMinor('SHD', out.shardYieldMinor)}**.`,
        fields: [
          { name: 'Vein Stamina', value: `${out.newStamina}/100`, inline: true },
          { name: 'Pickaxe Heat', value: `${out.newHeat}%${heatNote}`, inline: true },
          { name: 'Wallet', value: formatMinor('SHD', out.newWallet), inline: true },
        ],
      });
    }

    case 'deposit': {
      const amt = parseAmountOrAll(ctx.options.get('amount'));
      const out = store.depositAtomic(ctx.guildId, ctx.userId, amt, ctx.interactionId, nowMs);
      return embedReply({
        ephemeral: true,
        color: COLORS.copper,
        title: 'Vault Deposit Complete',
        description: `Deposited **${formatMinor('SHD', out.movedMinor)}** into your bank vault.`,
        fields: [
          { name: 'Wallet', value: formatMinor('SHD', out.newWallet), inline: true },
          { name: 'Bank Vault', value: `${formatMinor('SHD', out.newBank)} / ${formatMinor('SHD', out.vaultCap)}`, inline: true },
        ],
      });
    }

    case 'withdraw': {
      const amt = parseAmountOrAll(ctx.options.get('amount'));
      const out = store.withdrawAtomic(ctx.guildId, ctx.userId, amt, ctx.interactionId, nowMs);
      return embedReply({
        ephemeral: true,
        color: COLORS.copper,
        title: 'Vault Withdrawal Complete',
        description: `Withdrew **${formatMinor('SHD', out.movedMinor)}** to your wallet.`,
        fields: [
          { name: 'Wallet', value: formatMinor('SHD', out.newWallet), inline: true },
          { name: 'Bank Vault', value: formatMinor('SHD', out.newBank), inline: true },
        ],
      });
    }

    case 'transfer': {
      const recipientOpt = ctx.options.get('user');
      if (typeof recipientOpt !== 'string' || recipientOpt.length === 0) {
        throw new EconError('InvalidInput', 'A valid recipient user is required.');
      }
      if (recipientOpt === ctx.userId) {
        throw new EconError('InvalidInput', 'Cannot transfer to your own account.');
      }
      const currency = parseCurrency(ctx.options.get('currency'));
      const rawAmt = ctx.options.get('amount');
      const amountMinor = parseAmountToMinor(typeof rawAmt === 'string' ? rawAmt : '', currency);

      const fromIds = store.ensureUserAccounts(ctx.guildId, ctx.userId, nowMs);
      const toIds = store.ensureUserAccounts(ctx.guildId, recipientOpt, nowMs);
      const fromAcct = currency === 'SHD' ? fromIds.shdWallet : fromIds.blnWallet;
      const toAcct = currency === 'SHD' ? toIds.shdWallet : toIds.blnWallet;

      const split = store.transferAtomic({
        guildId: ctx.guildId,
        fromAccountId: fromAcct,
        toAccountId: toAcct,
        currency,
        amountMinor,
        feeBps: TRANSFER_FEE_BPS,
        minFeeMinor: TRANSFER_MIN_FEE_MINOR,
        actorUserId: ctx.userId,
        idempotencyKey: ctx.interactionId,
        nowMs,
      });
      return embedReply({
        ephemeral: false,
        color: COLORS.copper,
        title: 'Transfer Receipt',
        description: `<@${ctx.userId}> transferred **${formatMinor(currency, split.netMinor)}** to <@${recipientOpt}>.`,
        fields: [
          { name: 'Gross', value: formatMinor(currency, amountMinor), inline: true },
          { name: 'Fee Burned (1%)', value: formatMinor(currency, split.feeMinor), inline: true },
          { name: 'Sender Balance', value: formatMinor(currency, store.balance(fromAcct)), inline: true },
        ],
      });
    }

    case 'audit-supply': {
      if (!hasManageServerPerm(ctx.permissions)) {
        return errorReply('Permission Denied', 'Requires `Manage Server` permission (no Administrator needed).');
      }
      const report = store.auditGuild(ctx.guildId);
      const fmtCurrency = (c: CurrencyAuditReport): string =>
        [
          `Account drift: **${formatMinor(c.currency, c.accountBalanceDrift)}**`,
          `Ledger drift: **${formatMinor(c.currency, c.ledgerDrift)}**`,
          `Unbalanced txs: **${c.unbalancedTransactions}**`,
          `Acct/ledger mismatches: **${c.accountLedgerMismatches}**`,
          `Negative non-mint: **${c.negativeNonMintAccounts}**`,
          `Invalid refs: **${c.invalidLedgerReferences}**`,
        ].join('\n');

      return embedReply({
        ephemeral: true,
        color: report.healthy ? COLORS.copper : COLORS.oxblood,
        title: report.healthy ? 'Supply Audit — Conserved' : 'Supply Audit — DRIFT DETECTED',
        description: report.healthy
          ? 'All account balances, ledger entries, per-transaction sums, and references reconciled cleanly.'
          : 'One or more conservation or reconciliation checks failed. Inspect the fields below.',
        fields: [
          { name: 'Shards (SHD)', value: fmtCurrency(report.shd), inline: true },
          { name: 'Bullion (BLN)', value: fmtCurrency(report.bln), inline: true },
        ],
      });
    }

    default:
      return errorReply('Unknown Command', `Command \`/${ctx.commandName}\` is not implemented yet.`);
  }
}

export function dispatchCommand(
  ctx: CommandContext,
  store: SqliteLedgerStore,
  nowMs: number,
  rngInt: (max: number) => number,
): string {
  try {
    if (MUTATING_COMMANDS.has(ctx.commandName)) {
      return store.runIdempotentCommand(
        ctx.interactionId,
        ctx.guildId,
        ctx.commandName,
        nowMs,
        () => JSON.stringify(executeCommand(ctx, store, nowMs, rngInt)),
      );
    }
    return JSON.stringify(executeCommand(ctx, store, nowMs, rngInt));
  } catch (err) {
    return JSON.stringify(formatError(err));
  }
}
