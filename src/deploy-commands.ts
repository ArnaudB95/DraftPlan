import "dotenv/config";
import { REST, Routes } from "discord.js";
import { commands } from "./commands/index.js";

function requireEnv(name: "DISCORD_TOKEN" | "DISCORD_CLIENT_ID" | "DISCORD_GUILD_ID") {
  const value = process.env[name];

  if (!value) {
    throw new Error(`Missing ${name} in environment.`);
  }

  return value;
}

const token = requireEnv("DISCORD_TOKEN");
const clientId = requireEnv("DISCORD_CLIENT_ID");
const guildId = requireEnv("DISCORD_GUILD_ID");

const rest = new REST({ version: "10" }).setToken(token);

async function deployCommands() {
  await rest.put(Routes.applicationGuildCommands(clientId, guildId), {
    body: commands.map((command) => command.data.toJSON()),
  });

  console.log(`Deployed ${commands.length} command(s) to guild ${guildId}.`);
}

deployCommands().catch((error) => {
  console.error("Failed to deploy commands.", error);
  process.exitCode = 1;
});
