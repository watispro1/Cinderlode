import fs from 'node:fs';
import { REST } from '@discordjs/rest';
import { Routes } from 'discord-api-types/v10';
import { Client, Events, GatewayIntentBits } from 'discord.js';
import { COMMAND_DEFINITIONS } from './discord/commands.js';
import { handleGatewaySlashInteraction } from './discord/gateway-handler.js';
import { SqliteLedgerStore } from './storage/sqlite-store.js';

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

// Least-privilege Gateway posture: Guilds intent only (zero privileged intents, zero Administrator).
const client = new Client({
  intents: [GatewayIntentBits.Guilds],
});

client.once(Events.ClientReady, async (readyClient) => {
  console.log(`cinderlode gateway logged in as ${readyClient.user.tag} (db=${dbUrl})`);

  if (!autoRegister) {
    return;
  }
  const appId = process.env['DISCORD_APP_ID']?.trim() || readyClient.application.id;
  try {
    const rest = new REST({ version: '10' }).setToken(token);
    const route = devGuildId
      ? Routes.applicationGuildCommands(appId, devGuildId)
      : Routes.applicationCommands(appId);
    await rest.put(route, { body: COMMAND_DEFINITIONS });
    console.log(
      `cinderlode registered ${COMMAND_DEFINITIONS.length} commands (${devGuildId ? `guild ${devGuildId}` : 'global'})`,
    );
  } catch (err) {
    console.error('cinderlode command auto-registration failed:', err);
  }
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand()) {
    return;
  }
  await handleGatewaySlashInteraction(interaction, store);
});

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`cinderlode gateway received ${signal}, shutting down...`);
  void client.destroy().finally(() => {
    store.close();
    process.exit(0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

void client.login(token).catch((err: unknown) => {
  console.error('cinderlode gateway login failed:', err);
  store.close();
  process.exit(1);
});
