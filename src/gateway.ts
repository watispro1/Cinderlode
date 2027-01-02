import fs from 'node:fs';
import { createLumen, deployCommands } from '@watispro1/lumenkit';
import { Client, Events, GatewayIntentBits } from 'discord.js';
import { createCinderlodePlugin } from './plugins/cinderlode-plugin.js';
import { SqliteLedgerStore, startIdempotencyPruneLoop } from './storage/sqlite-store.js';

/**
 * Loads key=value pairs from `.env` if present without overriding existing process.env vars.
 */
function loadDotEnvIfPresent(): void {
  if (!fs.existsSync('.env')) {
    return;
  }
  const content = fs.readFileSync('.env', 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined || process.env[key] === '') {
      process.env[key] = value;
    }
  }
}

loadDotEnvIfPresent();

const token = process.env['DISCORD_BOT_TOKEN'];
if (!token) {
  console.error('Missing DISCORD_BOT_TOKEN in environment or .env file.');
  process.exit(1);
}

const dbUrl = process.env['DB_URL'] ?? './data/cinderlode.db';
const devGuildId = process.env['DISCORD_DEV_GUILD_ID']?.trim() || undefined;
const autoRegister = process.env['AUTO_REGISTER_COMMANDS'] !== 'false';

const store = SqliteLedgerStore.open(dbUrl);
const pruneTimer = startIdempotencyPruneLoop(store);

// Least-privilege Gateway posture: Guilds intent only (zero privileged intents, zero Administrator).
const client = new Client({
  intents: [GatewayIntentBits.Guilds],
});

const lumen = createLumen(client);
await lumen.register(createCinderlodePlugin({ store }));

client.once(Events.ClientReady, async (readyClient) => {
  console.log(`cinderlode (LumenKit) logged in as ${readyClient.user.tag} (db=${dbUrl})`);

  if (!autoRegister) {
    return;
  }
  const applicationId = process.env['DISCORD_APP_ID']?.trim() || readyClient.application.id;
  try {
    const res = await deployCommands(lumen, {
      token,
      applicationId,
      ...(devGuildId ? { guildId: devGuildId } : {}),
    });
    console.log(
      `cinderlode deployed ${res.count} commands via LumenKit (${res.scope}${res.guildId ? ` ${res.guildId}` : ''})`,
    );
  } catch (err) {
    console.error('cinderlode LumenKit command deployment failed:', err);
  }
});

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(pruneTimer);
  console.log(`cinderlode (LumenKit) received ${signal}, shutting down...`);
  void lumen
    .detach()
    .catch((err: unknown) => console.error('cinderlode lumen detach error:', err))
    .finally(() => {
      void client.destroy().finally(() => {
        store.close();
        process.exit(0);
      });
    });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

void client.login(token).catch((err: unknown) => {
  console.error('cinderlode gateway login failed:', err);
  clearInterval(pruneTimer);
  store.close();
  process.exit(1);
});
