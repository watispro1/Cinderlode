import { createBot, loadDotEnv } from '@watispro1/lumenkit';
import { GatewayIntentBits } from 'discord.js';
import { createCinderlodePlugin } from './plugins/cinderlode-plugin.js';
import { createPanelPlugin } from './plugins/panel-plugin.js';
import { SqliteLedgerStore } from './storage/sqlite-store.js';

loadDotEnv();

const token = process.env['DISCORD_BOT_TOKEN'];
if (!token) {
  console.error('Missing DISCORD_BOT_TOKEN in environment or .env file.');
  process.exit(1);
}

const dbUrl = process.env['DB_URL'] ?? './data/cinderlode.db';
const devGuildId = process.env['DISCORD_DEV_GUILD_ID']?.trim() || undefined;
const appId = process.env['DISCORD_APP_ID']?.trim() || undefined;
const autoRegister = process.env['AUTO_REGISTER_COMMANDS'] !== 'false';

const store = SqliteLedgerStore.open(dbUrl);

// Least-privilege Gateway posture: Guilds intent only (zero privileged intents, zero Administrator).
const bot = createBot({
  token,
  intents: [GatewayIntentBits.Guilds],
  plugins: [createCinderlodePlugin({ store }), createPanelPlugin({ store })],
  deploy: {
    enabled: autoRegister,
    ...(appId ? { applicationId: appId } : {}),
    ...(devGuildId ? { guildId: devGuildId } : {}),
    onDeployed(res) {
      console.log(
        `cinderlode deployed ${res.count} commands via LumenKit (${res.scope}${res.guildId ? ` ${res.guildId}` : ''})`,
      );
    },
  },
  onReady(readyClient) {
    console.log(`cinderlode (LumenKit) logged in as ${readyClient.user?.tag} (db=${dbUrl})`);
  },
  onShutdown() {
    store.close();
  },
});

void bot.start().catch((err: unknown) => {
  console.error('cinderlode gateway login failed:', err);
  store.close();
  process.exit(1);
});
