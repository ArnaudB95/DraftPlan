import { PermissionFlagsBits, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { handlePublierDispos } from "../planner.js";

export const publierDisposCommand = {
  data: new SlashCommandBuilder()
    .setName("publier-dispos")
    .setDescription("Publie les blocs mensuels Dispos manquants (style parchemin).")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  async execute(interaction: ChatInputCommandInteraction) {
    await handlePublierDispos(interaction);
  },
};
