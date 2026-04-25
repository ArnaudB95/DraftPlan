import { PermissionFlagsBits, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { handleConfigurerVotes } from "../planner.js";

export const configurerVotesCommand = {
  data: new SlashCommandBuilder()
    .setName("configurer-votes")
    .setDescription("Configure les options de votes extension et lieu pour une date.")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption((option) =>
      option.setName("date").setDescription("Date au format YYYY-MM-DD").setRequired(true),
    )
    .addStringOption((option) =>
      option
        .setName("extensions")
        .setDescription("Options extension separees par virgules")
        .setRequired(true),
    )
    .addStringOption((option) =>
      option.setName("lieux").setDescription("Options lieu separees par virgules").setRequired(true),
    ),
  async execute(interaction: ChatInputCommandInteraction) {
    await handleConfigurerVotes(interaction);
  },
};
