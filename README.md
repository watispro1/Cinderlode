# Cinderlode

*"Smelt deep. Trade sharp. Hold the vein."*

**Cinderlode** is a zero pay-to-win, double-entry economy Discord bot built with exact `bigint` integer accounting, append-only SQLite WAL transactions, custom 16-bit animated pixel art, and [`@watispro1/lumenkit`](https://github.com/watispro1/LumenKit).

## Live Commands (12 Commands)

| Command | Description |
| --- | --- |
| `/balance [user]` | Inspect Wallet `SHD`, Vault `SHD` (with capacity), `BLN`, escrow, and ore inventory. |
| `/daily` | Claim your rolling 24-hour Shard stipend (`+5%`/day streak after day 1, capped at `+50%` on day 11; 48h streak window). |
| `/mine [depth]` | Spend Vein Stamina (max 100, regens 1 per 6m), manage Pickaxe Heat on an independent cooling clock, and extract raw ore. |
| `/inventory [user]` | View raw ore holdings, live Vein Stamina, Pickaxe Heat, daily streak, and Vault tier. |
| `/smelt <ore> <quantity>` | Refine mined ore into `SHD` or scarce `BLN` (`Oxblood Core`) with Shard fuel burn + `4%` refining fee burned to `system:sink_burn`. |
| `/vault [status\|upgrade]` | Check bank vault tier/capacity or burn Shards (`250 × tier² SHD`) to upgrade capacity. |
| `/npc [character]` | Meet Foreman Kael, Assayer Vex, and Vaultkeeper Orin with animated 16-bit pixel portraits. |
| `/deposit <amount>` | Move `SHD` from Wallet to Vault up to your Vault capacity (`all` supported). |
| `/withdraw <amount>` | Move `SHD` from Vault back to Wallet (`all` supported). |
| `/transfer <user> <currency> <amount>` | Send `SHD` or `BLN` to another player (`1%` fee, minimum `1` minor unit, burned to `system:sink_burn`). |
| `/panel` | Private control panel with Mine, Satchel, Furnace, and Vault tabs. Runs the same logic as the commands above; only its owner can use it. |
| `/audit-supply` | (`Manage Server` only, deferred response) Verify account balances, ledger entries, per-tx sums, reconciliation, and references across the guild. |

## Architecture

Cinderlode runs as a single outbound **Discord Gateway** Node.js 22+ process powered by [`@watispro1/lumenkit`](https://github.com/watispro1/LumenKit):

- **Least-Privilege Permissions:** Uses `GatewayIntentBits.Guilds` only — zero privileged intents, zero `Administrator` permission, no public domain or open inbound ports required.
- **Exact Integer Double-Entry Ledger:** All balances and fees use `bigint` minor units (`SHD` flecks, `BLN` micro-bars) committed atomically inside SQLite WAL `BEGIN IMMEDIATE` transactions alongside `idempotency_keys`.
- **Append-Only Ledger History:** SQLite triggers (`trg_ledger_entries_no_update`, `trg_ledger_entries_no_delete`) block any `UPDATE` or `DELETE` on `ledger_entries`.
- **Modular Plugin:** `createCinderlodePlugin({ store })` in [`src/plugins/cinderlode-plugin.ts`](./src/plugins/cinderlode-plugin.ts) can run standalone via `src/gateway.ts` or drop into any other `@watispro1/lumenkit` host bot.

## Local Verification

Requirements: Node.js 22+.

```bash
npm ci
npm run typecheck
npm test
npm run build
```

## Deploying on FadeHost (or any Node.js 22+ Host)

1. **Create the Discord Application (Least-Privilege):**
   - In the [Discord Developer Portal](https://discord.com/developers/applications), create **Cinderlode**.
   - Under **Bot**, copy your **Bot Token** (`DISCORD_BOT_TOKEN`). Leave **Interactions Endpoint URL** blank.
   - Under **OAuth2 → URL Generator**, select `bot` and `applications.commands` (**never** grant `Administrator`), then invite it to your server.
2. **Configure & Start:**
   - Set **Node.js version** to **22** and clone `https://github.com/watispro1/Cinderlode` (`main`).
   - Create a `.env` file in the root directory (or set panel environment variables):
     ```env
     DISCORD_BOT_TOKEN=your_bot_token_here
     DISCORD_DEV_GUILD_ID=your_private_test_server_id
     DB_URL=./data/cinderlode.db
     ```
   - Build and start:
     ```bash
     npm ci
     npm run build
     npm start
     ```
   - On startup, LumenKit logs in and deploys all 12 commands automatically.

### Running via Docker (Optional)

```bash
docker build -t cinderlode .
docker run -d --name cinderlode --restart unless-stopped \
  --env-file .env \
  -v cinderlode_data:/data \
  cinderlode
```

## Online SQLite WAL Backups

Never copy a live `.db` file directly while WAL mode is active. Use the built-in online backup command, which writes a consistent snapshot via parameterised `VACUUM INTO ?` to a temporary file, atomically renames it into place, and verifies `PRAGMA integrity_check`:

```bash
DB_URL=./data/cinderlode.db npm run backup
```

You can also pass an explicit destination path:

```bash
DB_URL=./data/cinderlode.db node dist/backup.js ./data/backups/manual.db
```

Copy the resulting `.db` snapshot **off-host** and periodically verify restores by opening the backup read-only with `PRAGMA integrity_check`.
