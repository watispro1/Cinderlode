# Cinderlode

*"Smelt deep. Trade sharp. Hold the vein."*

**Cinderlode** is a zero pay-to-win, double-entry economy Discord bot built with exact `bigint` integer accounting, atomic SQLite WAL transactions, and an audited Go 1.24 Ed25519 verification sidecar.

## Live Economy Commands (10 Commands)

| Command | Description |
| --- | --- |
| `/balance [user]` | Inspect Wallet `SHD`, Vault `SHD` (with capacity), `BLN`, escrow, and ore inventory. |
| `/daily` | Claim your rolling 24-hour Shard stipend (`+5%`/day streak after day 1, capped at `+50%` on day 11; 48h streak window). |
| `/mine [depth]` | Spend Vein Stamina (max 100, regens 1 per 6m with fractional progress preserved), manage Pickaxe Heat, and extract raw ore. |
| `/inventory [user]` | View raw ore holdings, live Vein Stamina, Pickaxe Heat, daily streak, and Vault tier. |
| `/smelt <ore> <quantity>` | Refine mined ore into `SHD` or scarce `BLN` (`Oxblood Core`) with Shard fuel burn + `4%` refining fee burned to `system:sink_burn`. |
| `/vault [status\|upgrade]` | Check bank vault tier/capacity or burn Shards (`250 * tier^2 SHD`) to upgrade capacity. |
| `/deposit <amount>` | Move `SHD` from Wallet to Vault up to your Vault capacity (`all` supported). |
| `/withdraw <amount>` | Move `SHD` from Vault back to Wallet (`all` supported). |
| `/transfer <user> <currency> <amount>` | Send `SHD` or `BLN` to another player (`1%` fee, minimum `1` minor unit, burned to `system:sink_burn`). |
| `/audit-supply` | (`Manage Server` only, deferred response) Verify account balances, ledger entries, per-tx sums, reconciliation, and references across the guild. |

> **Scope Freeze:** Additional verticals (`/smelt`, vault upgrades, limit-order market) are intentionally deferred until this 7-command loop runs live with zero conservation drift and zero replay double-spends. See [`context.md`](./context.md).

## Architecture

1. **Caddy 2 (`edge-proxy/Caddyfile`)** terminates TLS 1.3 and forwards only `/interactions` and `/healthz`.
2. **Go 1.24 `ed25519_verifier` (`edge-proxy/ed25519_verifier`)** verifies `X-Signature-Ed25519` using Go stdlib `crypto/ed25519`, enforces a `±5s` `X-Signature-Timestamp` replay window, caps body size at 1 MiB, and enforces a 2.5s upstream timeout.
3. **Cinderlode Core (`src/`)** runs on Node.js 22+ TypeScript, listens strictly on `127.0.0.1:8080`, and commits every ledger mutation + `idempotency_keys` record atomically inside SQLite WAL `BEGIN IMMEDIATE` transactions.

## Local Verification

Requirements: Node.js 22+, Go 1.24+, `curl`, `bash`.

```bash
npm ci
npm run typecheck
npm test
npm run build
(cd edge-proxy/ed25519_verifier && go test -race ./... && CGO_ENABLED=0 go build -o ed25519_verifier .)
bash scripts/smoke.sh
```

## Deploying a Private Test Instance

### Option A: FadeHost / Node.js Bot Panel (Built on `@watispro1/lumenkit`) — Recommended for Fast Launch

Cinderlode's Gateway runner (`src/gateway.ts`) is built on [`@watispro1/lumenkit`](https://github.com/watispro1/LumenKit) (`createLumen`, `createCinderlodePlugin`, `deployCommands`), connecting outbound with `GatewayIntentBits.Guilds` only (zero privileged intents, zero `Administrator`, no public domain or open ports required).

1. **Create the Discord Application:**
   - In the [Discord Developer Portal](https://discord.com/developers/applications), create **Cinderlode**.
   - Under **Bot**, create/copy your **Bot Token** (`DISCORD_BOT_TOKEN`). Leave **Interactions Endpoint URL** blank (that is only for HTTP mode).
   - Under **OAuth2 → URL Generator**, select `bot` and `applications.commands` (never `Administrator`), then invite it to your private test server.
2. **Configure FadeHost (or any Node.js 22+ Panel):**
   - Set **Node.js version** to **22** in your panel's Startup settings.
   - Connect/clone `https://github.com/watispro1/Cinderlode` (branch `main`).
   - Create a `.env` file in the root directory (or set environment variables in the panel):
     ```env
     DISCORD_BOT_TOKEN=your_bot_token_here
     DISCORD_DEV_GUILD_ID=your_private_test_server_id
     DB_URL=./data/cinderlode.db
     ```
   - Build & start:
     ```bash
     npm ci
     npm run build
     npm start
     ```
   - On startup, LumenKit logs in and deploys all 7 commands automatically:
     ```text
     cinderlode (LumenKit) logged in as Cinderlode#0000 (db=./data/cinderlode.db)
     cinderlode deployed 7 commands via LumenKit (guild <your_server_id>)
     ```

You can also mount `createCinderlodePlugin({ store })` from `src/plugins/cinderlode-plugin.ts` directly inside any other `@watispro1/lumenkit` host bot.

---

### Option B: Single VPS with Docker Compose (HTTP Interactions + Go Ed25519 Edge)

#### 1. Create the Discord Application (Least-Privilege)

1. In the [Discord Developer Portal](https://discord.com/developers/applications), create a new application named **Cinderlode**.
2. Copy **Application ID** (`DISCORD_APP_ID`), **Public Key** (`DISCORD_PUBLIC_KEY`), and create a **Bot Token** (`DISCORD_BOT_TOKEN`).
3. Under **OAuth2 → URL Generator**, select only `applications.commands` (and `bot` if you want the bot user present in the server). **Never grant `Administrator`.**
4. Invite the app to your private test server.

#### 2. Configure Environment & Start the Stack

Point an `A`/`AAAA` DNS record for your domain (e.g. `bot.example.com`) at your VPS, ensure ports `80` and `443` are open, then:

```bash
cp .env.example .env
# Edit .env with DISCORD_APP_ID, DISCORD_PUBLIC_KEY, DISCORD_BOT_TOKEN,
# DISCORD_DEV_GUILD_ID (your private test server ID), and CINDERLODE_DOMAIN.

docker compose up -d --build
```

Verify the stack is healthy:

```bash
curl -fsS "https://${CINDERLODE_DOMAIN}/healthz"
# Expected: {"status":"ok"}
```

### 3. Set the Interactions Endpoint URL & Register Commands

1. In the Discord Developer Portal (**General Information → Interactions Endpoint URL**), set:
   ```text
   https://<CINDERLODE_DOMAIN>/interactions
   ```
   Discord will send a signed `PING` request; Caddy → `ed25519_verifier` → Core must return `{"type":1}` before Discord saves the URL.
2. Register the 7 slash commands against your test server (instant propagation when `DISCORD_DEV_GUILD_ID` is set):
   ```bash
   set -a && source .env && set +a
   npm run register-commands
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

Copy the resulting `.db` snapshot **off-host** (for example to object storage or another machine) and periodically test restoring it by opening it with `DB_URL=<snapshot> npm test` or `PRAGMA integrity_check`.
