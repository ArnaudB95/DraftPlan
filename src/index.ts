import "dotenv/config";
import {
  Client,
  Events,
  GatewayIntentBits,
  Collection,
  Partials,
  type ChatInputCommandInteraction,
} from "discord.js";
import { commands, type BotCommand } from "./commands/index.js";
import { attachPlannerInteractionHandler } from "./planner.js";

const token = process.env.DISCORD_TOKEN;

if (!token) {
  throw new Error("Missing DISCORD_TOKEN in environment.");
}

declare module "discord.js" {
  interface Client {
    commands: Collection<string, BotCommand>;
  }
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.DirectMessages,
  ],
  partials: [Partials.Message, Partials.Channel, Partials.Reaction, Partials.User],
});

globalThis.__draftPlanClient = client;

client.commands = new Collection(commands.map((command) => [command.data.name, command]));
attachPlannerInteractionHandler(client);

client.once(Events.ClientReady, (readyClient) => {
  console.log(`Bot connected as ${readyClient.user.tag}`);
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand()) {
    return;
  }

  const command = client.commands.get(interaction.commandName);

  if (!command) {
    await safeReply(interaction, "Commande inconnue.");
    return;
  }

  try {
    await command.execute(interaction);
  } catch (error) {
    console.error(`Command failed: ${interaction.commandName}`, error);
    await safeReply(interaction, "Une erreur est survenue pendant l'execution de la commande.");
  }
});

client.login(token);

async function safeReply(interaction: ChatInputCommandInteraction, content: string) {
  if (interaction.replied || interaction.deferred) {
    await interaction.followUp({ content, ephemeral: true });
    return;
  }

  await interaction.reply({ content, ephemeral: true });
}
