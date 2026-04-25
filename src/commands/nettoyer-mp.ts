import { PermissionFlagsBits, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { handleNettoyerMp } from "../planner.js";

export const nettoyerMpCommand = {
  data: new SlashCommandBuilder()
    .setName("nettoyer-mp")
    .setDescription("Supprime les derniers messages de ta conversation privee avec le bot.")
    .setDefaultMemberPermissions(PermissionFlagsBits.SendMessages)
    .addIntegerOption((o) =>
      o
        .setName("nombre")
        .setDescription("Nombre de messages a nettoyer (1-50, defaut 20)")
        .setRequired(false)
        .setMinValue(1)
        .setMaxValue(50),
    ),
  async execute(interaction: ChatInputCommandInteraction) {
    await handleNettoyerMp(interaction);
  },
};
