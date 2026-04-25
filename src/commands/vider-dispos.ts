import { PermissionFlagsBits, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { handleViderDispos } from "../planner.js";

export const viderDisposCommand = {
  data: new SlashCommandBuilder()
    .setName("vider-dispos")
    .setDescription("Supprime tous les messages du salon dispos.")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  async execute(interaction: ChatInputCommandInteraction) {
    await handleViderDispos(interaction);
  },
};
