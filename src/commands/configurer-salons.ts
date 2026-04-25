import { PermissionFlagsBits, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { handleConfigSalons } from "../planner.js";

export const configurerSalonsCommand = {
  data: new SlashCommandBuilder()
    .setName("configurer-salons")
    .setDescription("Configure les salons notice, draft-a-venir et dispos.")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addChannelOption((option) => option.setName("notice").setDescription("Salon notice").setRequired(true))
    .addChannelOption((option) =>
      option.setName("draft_venir").setDescription("Salon draft-a-venir").setRequired(true),
    )
    .addChannelOption((option) => option.setName("dispos").setDescription("Salon dispos").setRequired(true)),
  async execute(interaction: ChatInputCommandInteraction) {
    await handleConfigSalons(interaction);
  },
};
