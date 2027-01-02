import { REST } from '@discordjs/rest';
import { Routes } from 'discord-api-types/v10';
import { COMMAND_DEFINITIONS } from './discord/commands.js';
import { PANEL_COMMAND_DEFINITION } from './plugins/panel-plugin.js';

const appId = process.env['DISCORD_APP_ID'];
const token = process.env['DISCORD_BOT_TOKEN'];
const devGuildId = process.env['DISCORD_DEV_GUILD_ID'];

if (!appId || !token) {
  console.error('Missing DISCORD_APP_ID or DISCORD_BOT_TOKEN in environment.');
  process.exit(1);
}

const rest = new REST({ version: '10' }).setToken(token);

const route = devGuildId
  ? Routes.applicationGuildCommands(appId, devGuildId)
  : Routes.applicationCommands(appId);

const allCommands = [...COMMAND_DEFINITIONS, PANEL_COMMAND_DEFINITION];
await rest.put(route, { body: allCommands });
console.log(
  `Registered ${allCommands.length} Cinderlode commands (${devGuildId ? `guild ${devGuildId}` : 'global'}).`,
);
