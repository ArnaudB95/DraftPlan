import { PermissionFlagsBits, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { handleRetirerManuel } from "../planner.js";

export const retirerManuelCommand = {
  data: new SlashCommandBuilder()
    .setName("retirer-manuel")
    .setDescription("Retire manuellement des personnes ajoutees sur une date via bloc + emoji.")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption((o) =>
      o.setName("message_id").setDescription("ID du message du bloc mensuel").setRequired(true),
    )
    .addStringOption((o) =>
      o
        .setName("emoji")
        .setDescription("Lettre emoji de la date (A-Z ou 🇦-🇿)")
        .setRequired(true),
    )
    .addStringOption((o) =>
      o
        .setName("prenoms")
        .setDescription("Prenoms a retirer, separes par virgule")
        .setRequired(true),
    ),
  async execute(interaction: ChatInputCommandInteraction) {
    await handleRetirerManuel(interaction);
  },
};
