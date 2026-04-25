import { ChatInputCommandInteraction, SlashCommandBuilder } from "discord.js";

export const pingCommand = {
  data: new SlashCommandBuilder()
    .setName("ping")
    .setDescription("Verifie que le bot repond."),
  async execute(interaction: ChatInputCommandInteraction) {
    await interaction.reply("Pong.");
  },
};
