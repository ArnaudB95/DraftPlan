import { pingCommand } from "./ping.js";
import { configurerSalonsCommand } from "./configurer-salons.js";
import { publierDisposCommand } from "./publier-dispos.js";
import { configurerVotesCommand } from "./configurer-votes.js";
import { viderDisposCommand } from "./vider-dispos.js";
import { ajoutManuelCommand } from "./ajout-manuel.js";
import { retirerManuelCommand } from "./retirer-manuel.js";
import { nettoyerMpCommand } from "./nettoyer-mp.js";

export const commands = [
  pingCommand,
  configurerSalonsCommand,
  publierDisposCommand,
  configurerVotesCommand,
  viderDisposCommand,
  ajoutManuelCommand,
  retirerManuelCommand,
  nettoyerMpCommand,
];

export type BotCommand = (typeof commands)[number];
