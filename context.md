# Cinderlode — Technical & Architectural Specification (`context.md`)

**Status:** Active Development — Gateway-Only (`@watispro1/lumenkit` + SQLite WAL)
**Brand Name:** **Cinderlode** (*"Smelt deep. Trade sharp. Hold the vein."*)
**Runtime Stack:** TypeScript on Node.js 22+ (`discord.js` v14, `@watispro1/lumenkit`, `better-sqlite3` WAL + `bigint`)
**Monetization Model:** Zero Pay-to-Win (pure skill, time, strategy, and guild coordination; cosmetic-only vault themes)
**Discord Permission Posture:** Least-Privilege (`GatewayIntentBits.Guilds` only, **NO `Administrator` permission**)

---

## 1. Identity & Branding

| Attribute | Specification |
| --- | --- |
| **Bot Name** | **Cinderlode** |
| **Tagline** | *"Smelt deep. Trade sharp. Hold the vein."* |
| **Core Theme** | Underground minting, subterranean bullion smelting, and industrial metalcraft — zero cartoon bloat. |
| **Pixel Art & NPCs** | Custom 16-bit sprites & animated GIFs in `assets/pixel/` featuring **Foreman Kael**, **Assayer Vex**, and **Vaultkeeper Orin**. |

### 1.1 Official Color Palette

| Token | Name | Hex | Discord Decimal | Usage |
| --- | --- | --- | --- | --- |
| `--cl-obsidian` | **Matte Obsidian** | `#111315` | `1118997` | Default embed accent, dark canvas, neutral cards |
| `--cl-copper` | **Brushed Copper** | `#C87D4B` | `13139275` | Primary brand accent, mining/smelting/bullion embeds |
| `--cl-oxblood` | **Deep Oxblood** | `#5E141D` | `6165533` | Alerts, errors, destructive confirmations |
| `--cl-offwhite` | **Warm Off-White** | `#EAE5DC` | `15394268` | High-contrast text, typography highlights |

---

## 2. Architecture

Cinderlode runs as a single outbound **Discord Gateway** process built on [`@watispro1/lumenkit`](https://github.com/watispro1/LumenKit):

- **`src/domain/`** — Pure `bigint` economic rules (`currency.ts`, `ledger.ts`, `economy.ts`, `mining.ts`, `smelting.ts`, `npcs.ts`, `errors.ts`) with zero Discord or SQLite imports.
- **`src/storage/`** — Idempotent SQLite WAL migrations (`migrations.ts`, Migrations 1–4 including append-only `ledger_entries` triggers and independent `heat_updated_ms`) and atomic `BEGIN IMMEDIATE` store (`sqlite-store.ts`).
- **`src/discord/`** — Transport-agnostic command dispatcher (`commands.ts`), branded embeds (`embeds.ts`), and Gateway/attachment adapter (`gateway-handler.ts`).
- **`src/plugins/cinderlode-plugin.ts`** — Drop-in `@watispro1/lumenkit` plugin (`createCinderlodePlugin`, `LEDGER_STORE_SERVICE`, typed `cinderlodeButtonCodec` quick-action buttons, `guildOnly()`, `requirePermissions(ManageGuild)`).
- **`src/gateway.ts`** — Production entrypoint (`npm start`) using `createLumen`, `deployCommands`, and graceful `SIGTERM`/`SIGINT` shutdown.
- **`src/backup.ts`** — Online `VACUUM INTO ?` backup CLI (`npm run backup`) with read-only `PRAGMA integrity_check`.
- **`website/`** — Static industrial showcase site published via `.github/workflows/pages.yml`.

---

## 3. Core Economy & Double-Entry Ledger Invariants

### 3.1 Dual-Tier Integer Currency Model

Floating-point arithmetic is **strictly banned** for all currency, fee, tax, reward, and capacity math. Every monetary value uses exact `bigint` minor units in TypeScript and signed 64-bit `INTEGER` columns read with `defaultSafeIntegers(true)` in SQLite.

| Currency | Code | Precision | Role |
| --- | --- | --- | --- |
| **Shards** | `SHD` | `1 SHD = 100 flecks` (`1250n` → `12.50 SHD`) | Circulating wallet & vault currency for daily stipends, mining, smelting fuel, transfers, and vault upgrades. |
| **Bullion** | `BLN` | `1 BLN = 1,000,000 micro-bars` (`1_000_000n` → `1.0000 BLN`) | Scarce reserve asset minted by smelting `Oxblood Core`. |

### 3.2 Conservation & Safety Rules

1. **Zero-Sum Double-Entry:** Every mutation writes at least 2 `ledger_entries` rows under a single `tx_id` where `SUM(amount_minor) == 0n` per `currency_code`.
2. **Append-Only Ledger:** SQLite `BEFORE UPDATE` and `BEFORE DELETE` triggers abort any mutation to historical `ledger_entries`.
3. **System Treasury Accounts:** Minting debits `system:faucet_mint`; burning credits `system:sink_burn`. Only `system_mint` accounts may hold negative balances.
4. **Atomic Idempotency:** Mutating commands commit ledger writes and `idempotency_keys` inside the same `BEGIN IMMEDIATE` transaction.
5. **Exact Fee Conservation:** `splitFee(amount, feeBps, minFeeMinor)` guarantees `net + fee === amount` and rejects transfers where `amount <= minFeeMinor`.

---

## 4. Live Commands (11 Commands)

| Command | Behavior |
| --- | --- |
| `/balance [user]` | Shows Wallet `SHD`, Vault `SHD` (with capacity), `BLN`, escrow, and ore inventory. |
| `/daily` | Rolling 24-hour Shard stipend (`100.00 SHD` base) with `+5%`/day streak after day 1 (capped at `+50%` on **day 11**; 48h streak window). |
| `/mine [depth]` | Spends Vein Stamina (max 100, regens 1/6m), builds Pickaxe Heat on an independent cooling clock (`heat_updated_ms`, overheat `>90%`), and extracts ore + Shards. |
| `/inventory [user]` | Shows raw ore holdings, live Vein Stamina, Pickaxe Heat, daily streak, and Vault tier. |
| `/smelt <ore> <quantity>` | Refines mined ore into `SHD` or `BLN` (`Oxblood Core`), burning Shard fuel + 4% refining fee to `system:sink_burn`. |
| `/vault [status\|upgrade]` | Shows vault tier/capacity or burns `250 × tier² SHD` to upgrade capacity (`500 × tier² SHD`). |
| `/npc [character]` | Displays animated 16-bit NPC portraits (**Foreman Kael**, **Assayer Vex**, **Vaultkeeper Orin**) and station guides. |
| `/deposit <amount>` | Moves `SHD` from Wallet to Vault up to capacity (`all` supported). |
| `/withdraw <amount>` | Moves `SHD` from Vault to Wallet (`all` supported). |
| `/transfer <user> <currency> <amount>` | Transfers `SHD` or `BLN` with a `1%` fee (`TRANSFER_FEE_BPS = 100`, min `1` minor unit) burned to `system:sink_burn`. Self-transfers rejected. |
| `/audit-supply` | (`Manage Server` only, deferred response) Verifies account balance zero-sum, ledger zero-sum, per-tx zero-sum, account-to-ledger reconciliation, non-mint non-negativity, and ledger references. |

---

## 5. Operational & Security Posture

- **SQLite Durability:** `PRAGMA journal_mode = WAL`, `PRAGMA foreign_keys = ON`, `PRAGMA busy_timeout = 5000`, append-only triggers on `ledger_entries`.
- **Online Backups:** Run `DB_URL=./data/cinderlode.db npm run backup` (parameterised `VACUUM INTO ?` via temp file + atomic rename + `PRAGMA integrity_check`), and copy backups off-host.
- **Verification Suite:** CI runs `npm run typecheck`, `npm test` (including 10,000-trial `fast-check` conservation), `npm run build`, `dist/gateway.js` boot check, and `npm run backup`.
