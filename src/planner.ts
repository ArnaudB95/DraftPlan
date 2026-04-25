import {
  ChannelType,
  EmbedBuilder,
  Events,
  type ChatInputCommandInteraction,
  type Client,
  type DMChannel,
  type GuildTextBasedChannel,
  type Message,
  type MessageReaction,
  type PartialMessageReaction,
  type PartialUser,
  type StringSelectMenuInteraction,
  type User,
} from "discord.js";
import Holidays from "date-holidays";
import { loadState, saveState, type BotState, type DraftEvent, type MonthBlock } from "./state.js";

const MAX_PARTICIPANTS = 8;
const REMINDER_DELAY_MS = 30_000;
const ACK_DELETE_MS = 10_000;
const LOOKAHEAD_MONTHS = 2;
const DM_FLOW_DELETE_MS = 8000;
const DM_CLEANUP_DEFAULT = 20;
const DM_CLEANUP_MAX = 50;

const LETTER_EMOJIS = [
  "🇦",
  "🇧",
  "🇨",
  "🇩",
  "🇪",
  "🇫",
  "🇬",
  "🇭",
  "🇮",
  "🇯",
  "🇰",
  "🇱",
  "🇲",
  "🇳",
  "🇴",
  "🇵",
  "🇶",
  "🇷",
  "🇸",
  "🇹",
  "🇺",
  "🇻",
  "🇼",
  "🇽",
  "🇾",
  "🇿",
] as const;

const PLUS_EMOJI = "➕";
const MINUS_EMOJI = "➖";
const REACTION_SETTLE_MS = 450;

type ReminderBatch = { names: Set<string>; timeout: NodeJS.Timeout };
const reminderBatches = new Map<string, ReminderBatch>();

type ReactionMode = "add" | "remove";
type ManualFlowMode = "add" | "remove";

let reactionProcessingQueue: Promise<void> = Promise.resolve();
let stateMutationQueue: Promise<void> = Promise.resolve();
const pendingReactionTimers = new Map<string, NodeJS.Timeout>();
const activeManualFlows = new Set<string>();
const pendingReactionEvents = new Map<string, {
  client: Client;
  reaction: MessageReaction | PartialMessageReaction;
  userId: string;
  mode: ReactionMode;
}>();

function mutateState<T>(mutator: (state: BotState) => Promise<T> | T): Promise<T> {
  const run = stateMutationQueue.then(async () => {
    const state = await loadState();
    const result = await mutator(state);
    await saveState(state);
    return result;
  });

  stateMutationQueue = run.then(() => undefined, () => undefined);
  return run;
}

export function attachPlannerInteractionHandler(client: Client): void {
  client.on(Events.MessageReactionAdd, (reaction, user) => {
    scheduleReactionChange(client, reaction, user, "add");
  });

  client.on(Events.MessageReactionRemove, (reaction, user) => {
    scheduleReactionChange(client, reaction, user, "remove");
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    if (interaction.isStringSelectMenu()) {
      await handleSelect(interaction);
    }
  });
}

function buildReactionIntentKey(
  reaction: MessageReaction | PartialMessageReaction,
  userId: string,
): string | null {
  const messageId = reaction.message.id;
  const emoji = reaction.emoji.name;
  if (!messageId || !emoji) {
    return null;
  }

  return `${messageId}:${emoji}:${userId}`;
}

function scheduleReactionChange(
  client: Client,
  reaction: MessageReaction | PartialMessageReaction,
  user: User | PartialUser,
  mode: ReactionMode,
) {
  if (user.bot) {
    return;
  }

  const key = buildReactionIntentKey(reaction, user.id);
  if (!key) {
    return;
  }

  pendingReactionEvents.set(key, {
    client,
    reaction,
    userId: user.id,
    mode,
  });

  const existingTimer = pendingReactionTimers.get(key);
  if (existingTimer) {
    clearTimeout(existingTimer);
  }

  const timer = setTimeout(() => {
    pendingReactionTimers.delete(key);
    const event = pendingReactionEvents.get(key);
    pendingReactionEvents.delete(key);
    if (!event) {
      return;
    }

    enqueueReactionChange(event.client, event.reaction, event.userId, event.mode);
  }, REACTION_SETTLE_MS);

  pendingReactionTimers.set(key, timer);
}

function enqueueReactionChange(
  client: Client,
  reaction: MessageReaction | PartialMessageReaction,
  userId: string,
  mode: ReactionMode,
) {
  reactionProcessingQueue = reactionProcessingQueue
    .then(async () => {
      await handleReactionChange(client, reaction, userId, mode);
    })
    .catch(() => {
      // Keep queue alive even if one reaction processing fails.
    });
}

export async function handleConfigSalons(interaction: ChatInputCommandInteraction) {
  const notice = interaction.options.getChannel("notice", true, [ChannelType.GuildText]);
  const draft = interaction.options.getChannel("draft_venir", true, [ChannelType.GuildText]);
  const dispos = interaction.options.getChannel("dispos", true, [ChannelType.GuildText]);

  await mutateState((state) => {
    state.config.noticeChannelId = notice.id;
    state.config.draftChannelId = draft.id;
    state.config.disposChannelId = dispos.id;
  });

  await ackWithAutoDelete(
    interaction,
    `Salons configurés:\n- Notice: <#${notice.id}>\n- Draft à venir: <#${draft.id}>\n- Dispos: <#${dispos.id}>`,
  );
}

export async function handlePublierDispos(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply();

  const createdMonths = await mutateState(async (state) => {
    const channel = await getDisposChannel(interaction.client, state.config.disposChannelId);
    if (!channel) {
      return null;
    }

    const groups = groupByMonth(generateUpcomingDates(LOOKAHEAD_MONTHS));
    const nextCreatedMonths: string[] = [];

    for (const [monthKey, monthDates] of groups) {
      if (await hasValidMonthBlock(interaction.client, state, monthKey)) {
        continue;
      }

      ensureEventsForMonth(state, monthKey, monthDates, channel.id);
      const block = await createMonthBlockMessage(channel, state, monthKey);
      state.monthBlocks[monthKey] = block;
      nextCreatedMonths.push(monthKey);
    }

    return nextCreatedMonths;
  });

  if (!createdMonths) {
    await interaction.editReply({ content: "Salon Dispos introuvable. Utilise /configurer-salons d'abord." });
    await deleteInteractionReplyAfter(interaction, ACK_DELETE_MS);
    return;
  }

  const createdText =
    createdMonths.length === 0
      ? "Aucun nouveau mois à publier (tous les mois à venir sont déjà affichés)."
      : `Nouveaux mois publiés: ${createdMonths.join(", ")}.`;

  await interaction.editReply({ content: createdText });
  await deleteInteractionReplyAfter(interaction, ACK_DELETE_MS);
}

export async function handleAjoutManuel(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply();

  const messageId = interaction.options.getString("message_id", true).trim();
  const emojiRaw = interaction.options.getString("emoji", true).trim();
  const names = splitCsv(interaction.options.getString("prenoms", true));

  if (names.length === 0) {
    await interaction.editReply({ content: "Aucun prénom détecté." });
    await deleteInteractionReplyAfter(interaction, ACK_DELETE_MS);
    return;
  }

  const result = await mutateState(async (state) => {
    const block = Object.values(state.monthBlocks).find((b) => b.messageId === messageId);
    if (!block) {
      return { status: "missing-block" as const };
    }

    const emoji = normalizeEmoji(emojiRaw);
    if (!emoji) {
      return { status: "invalid-emoji" as const };
    }

    const dateKeys = block.emojiToDates[emoji];
    if (!dateKeys || dateKeys.length === 0) {
      return { status: "missing-date-map" as const };
    }

    const dateKey = dateKeys[0];
    const event = state.events[dateKey];
    if (!event) {
      return { status: "missing-event" as const };
    }

    const accepted = addManualNames(event, names);
    await refreshMonthBlock(interaction.client, state, block.monthKey);
    if (event.locked && !event.movedToDraft) {
      await moveEventToDraftChannel(interaction.client, event, state.config.draftChannelId);
    }

    return {
      status: "ok" as const,
      accepted,
      label: event.label,
      hasMultiDateLetter: dateKeys.length > 1,
    };
  });

  if (result.status === "missing-block") {
    await interaction.editReply({ content: "Message de bloc introuvable." });
    await deleteInteractionReplyAfter(interaction, ACK_DELETE_MS);
    return;
  }

  if (result.status === "invalid-emoji") {
    await interaction.editReply({ content: "Emoji invalide. Utilise A-Z ou 🇦-🇿." });
    await deleteInteractionReplyAfter(interaction, ACK_DELETE_MS);
    return;
  }

  if (result.status === "missing-date-map") {
    await interaction.editReply({ content: "Aucune date associée à cet emoji dans ce bloc." });
    await deleteInteractionReplyAfter(interaction, ACK_DELETE_MS);
    return;
  }

  if (result.status === "missing-event") {
    await interaction.editReply({ content: "Date introuvable." });
    await deleteInteractionReplyAfter(interaction, ACK_DELETE_MS);
    return;
  }

  queueInviteReminder(interaction.user.id, result.accepted);

  const suffix = result.hasMultiDateLetter ? " (plusieurs dates partagent cette lettre, 1re date prise)" : "";
  await interaction.editReply({
    content: `Ajout manuel: ${result.accepted.length} personne(s) sur ${result.label}.${suffix}`,
  });
  await deleteInteractionReplyAfter(interaction, ACK_DELETE_MS);
}

export async function handleRetirerManuel(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply();

  const messageId = interaction.options.getString("message_id", true).trim();
  const emojiRaw = interaction.options.getString("emoji", true).trim();
  const names = splitCsv(interaction.options.getString("prenoms", true));

  if (names.length === 0) {
    await interaction.editReply({ content: "Aucun prénom détecté." });
    await deleteInteractionReplyAfter(interaction, ACK_DELETE_MS);
    return;
  }

  const result = await mutateState(async (state) => {
    const block = Object.values(state.monthBlocks).find((b) => b.messageId === messageId);
    if (!block) {
      return { status: "missing-block" as const };
    }

    const emoji = normalizeEmoji(emojiRaw);
    if (!emoji) {
      return { status: "invalid-emoji" as const };
    }

    const dateKeys = block.emojiToDates[emoji];
    if (!dateKeys || dateKeys.length === 0) {
      return { status: "missing-date-map" as const };
    }

    const dateKey = dateKeys[0];
    const event = state.events[dateKey];
    if (!event) {
      return { status: "missing-event" as const };
    }

    const removed = removeManualNames(event, names);
    await refreshMonthBlock(interaction.client, state, block.monthKey);

    return {
      status: "ok" as const,
      removed,
      label: event.label,
      hasMultiDateLetter: dateKeys.length > 1,
    };
  });

  if (result.status === "missing-block") {
    await interaction.editReply({ content: "Message de bloc introuvable." });
    await deleteInteractionReplyAfter(interaction, ACK_DELETE_MS);
    return;
  }

  if (result.status === "invalid-emoji") {
    await interaction.editReply({ content: "Emoji invalide. Utilise A-Z ou 🇦-🇿." });
    await deleteInteractionReplyAfter(interaction, ACK_DELETE_MS);
    return;
  }

  if (result.status === "missing-date-map") {
    await interaction.editReply({ content: "Aucune date associée à cet emoji dans ce bloc." });
    await deleteInteractionReplyAfter(interaction, ACK_DELETE_MS);
    return;
  }

  if (result.status === "missing-event") {
    await interaction.editReply({ content: "Date introuvable." });
    await deleteInteractionReplyAfter(interaction, ACK_DELETE_MS);
    return;
  }

  const suffix = result.hasMultiDateLetter ? " (plusieurs dates partagent cette lettre, 1re date prise)" : "";
  await interaction.editReply({
    content: `Retrait manuel: ${result.removed.length} personne(s) retirée(s) sur ${result.label}.${suffix}`,
  });
  await deleteInteractionReplyAfter(interaction, ACK_DELETE_MS);
}

export async function handleViderDispos(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply();

  const deleted = await mutateState(async (state) => {
    const channel = await getDisposChannel(interaction.client, state.config.disposChannelId);
    if (!channel) {
      return null;
    }

    const nextDeleted = await purgeChannelMessages(channel);
    state.monthBlocks = {};

    for (const [dateKey, event] of Object.entries(state.events)) {
      if (!event.movedToDraft) {
        delete state.events[dateKey];
      }
    }

    return nextDeleted;
  });

  if (deleted === null) {
    await interaction.editReply({ content: "Salon Dispos introuvable." });
    await deleteInteractionReplyAfter(interaction, ACK_DELETE_MS);
    return;
  }

  await interaction.editReply({ content: `Salon Dispos vidé (${deleted} message(s) supprimé(s)).` });
  await deleteInteractionReplyAfter(interaction, ACK_DELETE_MS);
}

export async function handleConfigurerVotes(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply();

  const date = interaction.options.getString("date", true);
  const extensionOptions = splitCsv(interaction.options.getString("extensions", true));
  const locationOptions = splitCsv(interaction.options.getString("lieux", true));

  if (extensionOptions.length < 2 || locationOptions.length < 2) {
    await interaction.editReply({ content: "Il faut au moins 2 options pour extensions et 2 pour lieux." });
    await deleteInteractionReplyAfter(interaction, ACK_DELETE_MS);
    return;
  }

  const configured = await mutateState(async (state) => {
    const event = state.events[date];
    if (!event) {
      return false;
    }

    event.poll = {
      extensionOptions,
      locationOptions,
      extensionVotes: event.poll?.extensionVotes ?? {},
      locationVotes: event.poll?.locationVotes ?? {},
      extensionMessageId: event.poll?.extensionMessageId,
      locationMessageId: event.poll?.locationMessageId,
      draftChannelId: state.config.draftChannelId,
    };

    await publishOrRefreshPollMessages(interaction.client, event, state.config.draftChannelId);
    return true;
  });

  if (!configured) {
    await interaction.editReply({ content: "Date inconnue. Format attendu: YYYY-MM-DD." });
    await deleteInteractionReplyAfter(interaction, ACK_DELETE_MS);
    return;
  }

  await interaction.editReply({ content: `Votes configurés pour ${date}.` });
  await deleteInteractionReplyAfter(interaction, ACK_DELETE_MS);
}

export async function handleNettoyerMp(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ ephemeral: true });

  const requested = interaction.options.getInteger("nombre") ?? DM_CLEANUP_DEFAULT;
  const limit = Math.max(1, Math.min(DM_CLEANUP_MAX, requested));

  const dm = await interaction.user.createDM();
  const deleted = await purgeRecentDMMessages(dm, interaction.user.id, limit);

  await interaction.editReply({
    content: `Conversation privee nettoyee: ${deleted} message(s) supprime(s).`,
  });
  await deleteInteractionReplyAfter(interaction, ACK_DELETE_MS);
}

async function handleSelect(interaction: StringSelectMenuInteraction) {
  if (interaction.customId.startsWith("voteext:")) {
    await handleVoteSelect(interaction, "extension");
    return;
  }

  if (interaction.customId.startsWith("voteloc:")) {
    await handleVoteSelect(interaction, "location");
  }
}

async function handleReactionChange(
  client: Client,
  reaction: MessageReaction | PartialMessageReaction,
  userId: string,
  mode: ReactionMode,
) {
  const fullReaction = reaction.partial ? await reaction.fetch().catch(() => null) : reaction;
  if (!fullReaction) {
    return;
  }

  const message = fullReaction.message.partial ? await fullReaction.message.fetch().catch(() => null) : fullReaction.message;
  if (!message || !message.guildId) {
    return;
  }

  const emoji = fullReaction.emoji.name;
  if (!emoji) {
    return;
  }

  if ((emoji === PLUS_EMOJI || emoji === MINUS_EMOJI) && mode === "add") {
    const state = await loadState();
    const block = Object.values(state.monthBlocks).find((entry) => entry.messageId === message.id);
    if (!block) {
      return;
    }

    if (!activeManualFlows.has(userId)) {
      activeManualFlows.add(userId);
      const flowMode: ManualFlowMode = emoji === PLUS_EMOJI ? "add" : "remove";
      void startManualFlowDM(client, userId, state, block, flowMode)
        .catch(() => {})
        .finally(() => {
          activeManualFlows.delete(userId);
        });
    }

    await fullReaction.users.remove(userId).catch(() => {});
    return;
  }

  // Use live membership in the reaction to collapse bursty add/remove sequences
  // into one deterministic final state.
  const users = await fullReaction.users.fetch().catch(() => null);
  const shouldBePresent = users?.has(userId) ?? false;

  await mutateState(async (state) => {
    const block = Object.values(state.monthBlocks).find((entry) => entry.messageId === message.id);
    if (!block) {
      return;
    }

    const dateKeys = block.emojiToDates[emoji];
    if (!dateKeys || dateKeys.length === 0) {
      return;
    }

    const dateKey = dateKeys[0];
    const event = state.events[dateKey];
    if (!event) {
      return;
    }

    const wasChanged = shouldBePresent ? addPresence(event, userId) : removePresence(event, userId);
    if (!wasChanged) {
      return;
    }

    await refreshMonthBlock(client, state, block.monthKey);

    if (event.locked && !event.movedToDraft) {
      await moveEventToDraftChannel(client, event, state.config.draftChannelId);
    }
  });
}

function addPresence(event: DraftEvent, userId: string): boolean {
  if (event.participants.includes(userId)) {
    return false;
  }

  const total = event.participants.length + event.manualNames.length;
  if (event.locked || total >= MAX_PARTICIPANTS) {
    event.locked = true;
    return false;
  }

  event.participants.push(userId);
  if (event.participants.length + event.manualNames.length >= MAX_PARTICIPANTS) {
    event.locked = true;
  }

  return true;
}

function removePresence(event: DraftEvent, userId: string): boolean {
  if (!event.participants.includes(userId)) {
    return false;
  }

  event.participants = event.participants.filter((id) => id !== userId);
  if (event.participants.length + event.manualNames.length < MAX_PARTICIPANTS) {
    event.locked = false;
  }

  return true;
}

function addManualNames(event: DraftEvent, names: string[]): string[] {
  const total = event.participants.length + event.manualNames.length;
  const remaining = Math.max(0, MAX_PARTICIPANTS - total);
  if (remaining === 0 || event.locked) {
    return [];
  }

  const accepted = names.slice(0, remaining).filter((name) => !event.manualNames.includes(name));
  event.manualNames.push(...accepted);

  if (event.participants.length + event.manualNames.length >= MAX_PARTICIPANTS) {
    event.locked = true;
  }

  return accepted;
}

function removeManualNames(event: DraftEvent, names: string[]): string[] {
  if (names.length === 0 || event.manualNames.length === 0) {
    return [];
  }

  const wanted = new Set(names.map((name) => name.toLocaleLowerCase("fr-FR")));
  const removed: string[] = [];

  event.manualNames = event.manualNames.filter((existing) => {
    if (!wanted.has(existing.toLocaleLowerCase("fr-FR"))) {
      return true;
    }

    removed.push(existing);
    return false;
  });

  if (event.participants.length + event.manualNames.length < MAX_PARTICIPANTS) {
    event.locked = false;
  }

  return removed;
}

async function hasValidMonthBlock(client: Client, state: BotState, monthKey: string): Promise<boolean> {
  const block = state.monthBlocks[monthKey];
  if (!block) {
    return false;
  }

  const channel = await getDisposChannel(client, block.channelId);
  if (!channel) {
    return false;
  }

  const message = await channel.messages.fetch(block.messageId).catch(() => null);
  return Boolean(message);
}

function ensureEventsForMonth(
  state: BotState,
  monthKey: string,
  monthDates: Array<{ key: string; label: string }>,
  channelId: string,
) {
  for (const date of monthDates) {
    if (!state.events[date.key]) {
      state.events[date.key] = {
        dateKey: date.key,
        label: date.label,
        participants: [],
        manualNames: [],
        locked: false,
        movedToDraft: false,
        disposChannelId: channelId,
        monthKey,
      };
    } else {
      state.events[date.key].monthKey = monthKey;
      state.events[date.key].disposChannelId = channelId;
    }
  }
}

async function createMonthBlockMessage(channel: GuildTextBasedChannel, state: BotState, monthKey: string): Promise<MonthBlock> {
  const events = getMonthEvents(state, monthKey);
  const emojiToDates = mapEmojiToDates(events);
  const embed = buildMonthEmbed(monthKey, events, emojiToDates);
  const message = await channel.send({ embeds: [embed] });

  await seedBlockReactions(message, emojiToDates);

  return {
    monthKey,
    channelId: channel.id,
    messageId: message.id,
    emojiToDates,
  };
}

async function refreshMonthBlock(client: Client, state: BotState, monthKey: string) {
  const block = state.monthBlocks[monthKey];
  if (!block) {
    return;
  }

  const channel = await getDisposChannel(client, block.channelId);
  if (!channel) {
    return;
  }

  const message = await channel.messages.fetch(block.messageId).catch(() => null);
  if (!message) {
    return;
  }

  const events = getMonthEvents(state, monthKey);
  const embed = buildMonthEmbed(monthKey, events, block.emojiToDates);
  await message.edit({ embeds: [embed] });
}

function getMonthEvents(state: BotState, monthKey: string): DraftEvent[] {
  return Object.values(state.events)
    .filter((event) => !event.movedToDraft && event.monthKey === monthKey)
    .sort((a, b) => a.dateKey.localeCompare(b.dateKey));
}

function mapEmojiToDates(events: DraftEvent[]): Record<string, string[]> {
  const emojiToDates: Record<string, string[]> = {};
  for (let i = 0; i < events.length; i++) {
    const emoji = LETTER_EMOJIS[i % LETTER_EMOJIS.length];
    if (!emojiToDates[emoji]) {
      emojiToDates[emoji] = [];
    }
    emojiToDates[emoji].push(events[i].dateKey);
  }
  return emojiToDates;
}

function buildMonthEmbed(monthKey: string, events: DraftEvent[], emojiToDates: Record<string, string[]>) {
  const [year, month] = monthKey.split("-").map(Number);
  const monthLabel = new Date(year, month - 1, 1).toLocaleDateString("fr-FR", {
    month: "long",
    year: "numeric",
  });

  const dateToEmoji = buildDateToEmoji(emojiToDates);

  const lines = events.map((event) => {
    const emoji = dateToEmoji[event.dateKey] ?? "🇦";
    const count = event.participants.length + event.manualNames.length;
    const participants = event.participants.map((id) => `<@${id}>`);
    const allNames = [...participants, ...event.manualNames];
    const namesText =
      event.locked ? "🔒 complet" : allNames.length === 0 ? "(aucun inscrit)" : allNames.join(", ");

    const dayText = new Date(event.dateKey + "T00:00:00").toLocaleDateString("fr-FR", {
      weekday: "short",
      day: "2-digit",
      month: "2-digit",
    });

    return `${emoji} ${dayText} • ${count}/8 • ${namesText}`;
  });

  const emojiLegend = [...Object.keys(emojiToDates), PLUS_EMOJI, MINUS_EMOJI].join(" ");

  return new EmbedBuilder()
    .setTitle("🃏  MAGIC DRAFT  ✦  DISPONIBILITÉS")
    .setColor(0x3d1a00)
    .setDescription([
      `**✦ ${monthLabel.toUpperCase()} ✦**`,
      "〰〰〰〰〰〰〰〰〰〰〰〰",
      ...lines,
      "",
      "Réagis avec la lettre de la date pour te marquer présent.",
      `Emojis du bloc: ${emojiLegend}`,
      `➕: ajout manuel via MP`,
      `➖: retrait manuel via MP`,
    ].join("\n"));
}

function buildDateToEmoji(emojiToDates: Record<string, string[]>) {
  const map: Record<string, string> = {};
  for (const [emoji, dates] of Object.entries(emojiToDates)) {
    for (const date of dates) {
      if (!map[date]) {
        map[date] = emoji;
      }
    }
  }
  return map;
}

async function seedBlockReactions(message: Message, emojiToDates: Record<string, string[]>) {
  for (const emoji of Object.keys(emojiToDates)) {
    await message.react(emoji).catch(() => {});
  }
  await message.react(PLUS_EMOJI).catch(() => {});
  await message.react(MINUS_EMOJI).catch(() => {});
}

async function startManualFlowDM(
  client: Client,
  userId: string,
  state: BotState,
  block: MonthBlock,
  mode: ManualFlowMode,
) {
  try {
    const user = await client.users.fetch(userId);
    const dm = await user.createDM();
    const events = getMonthEvents(state, block.monthKey);
    const flowMessages: Message[] = [];

    if (events.length === 0) {
      const msg = await dm.send("Aucune date disponible dans ce bloc.");
      scheduleDMMessageDeletion([msg], DM_FLOW_DELETE_MS);
      return;
    }

    const [year, month] = block.monthKey.split("-").map(Number);
    const monthLabel = new Date(year, month - 1, 1).toLocaleDateString("fr-FR", {
      month: "long",
      year: "numeric",
    });

    const dateToEmoji = buildDateToEmoji(block.emojiToDates);
    const datesList = events
      .map((event) => {
        const date = new Date(event.dateKey + "T00:00:00");
        const day = date.toLocaleDateString("fr-FR", {
          weekday: "short",
          day: "2-digit",
          month: "2-digit",
        });
        const emoji = dateToEmoji[event.dateKey] ?? "🇦";
        return `${emoji} ${day}`;
      })
      .join("\n");

    const step1 = await dm.send([
      mode === "add" ? "Tu as clique sur ➕." : "Tu as clique sur ➖.",
      `Bloc cible: ${monthLabel}`,
      "Etape 1/2 - Quelle date veux-tu modifier ?",
      datesList,
      "Reponds au format JJ/MM (ex: 12/05).",
      "Tu peux aussi repondre avec la lettre/emoji du bloc (A ou 🇦).",
    ].join("\n"));
    flowMessages.push(step1);

    const dateReply = await waitForOneDMMessage(dm, user.id);
    if (!dateReply) {
      const cancelled = await dm.send("Aucune reponse recue, action annulee.");
      scheduleDMMessageDeletion([...flowMessages, cancelled], DM_FLOW_DELETE_MS);
      return;
    }
    flowMessages.push(dateReply);

    const event = resolveEventFromDateAnswer(dateReply.content, events, block);
    if (!event) {
      const invalid = await dm.send("Date invalide pour ce bloc, action annulee.");
      scheduleDMMessageDeletion([...flowMessages, invalid], DM_FLOW_DELETE_MS);
      return;
    }

    await dateReply.delete().catch(() => {});

    const picked = await dm.send(`Date choisie: ${event.label}`);
    const step2 = await dm.send(
      mode === "add"
        ? "Etape 2/2 - Donne le prenom a ajouter (ou plusieurs, separes par virgule)."
        : "Etape 2/2 - Donne le prenom a retirer (ou plusieurs, separes par virgule).",
    );
    flowMessages.push(picked, step2);

    const namesReply = await waitForOneDMMessage(dm, user.id);
    if (!namesReply) {
      const cancelled = await dm.send("Aucune reponse recue, action annulee.");
      scheduleDMMessageDeletion([...flowMessages, cancelled], DM_FLOW_DELETE_MS);
      return;
    }
    flowMessages.push(namesReply);

    const names = splitCsv(namesReply.content);
    if (names.length === 0) {
      const invalid = await dm.send("Aucun prenom detecte, action annulee.");
      scheduleDMMessageDeletion([...flowMessages, invalid], DM_FLOW_DELETE_MS);
      return;
    }

    await namesReply.delete().catch(() => {});

    const mutationResult = await mutateState(async (latestState) => {
      const latestEvent = latestState.events[event.dateKey];
      if (!latestEvent) {
        return { changed: [] as string[], label: event.label };
      }

      const changed = mode === "add" ? addManualNames(latestEvent, names) : removeManualNames(latestEvent, names);
      if (changed.length === 0) {
        return { changed, label: latestEvent.label };
      }

      await refreshMonthBlock(client, latestState, block.monthKey);

      if (mode === "add" && latestEvent.locked && !latestEvent.movedToDraft) {
        await moveEventToDraftChannel(client, latestEvent, latestState.config.draftChannelId);
      }

      return { changed, label: latestEvent.label };
    });

    if (mutationResult.changed.length === 0) {
      const impossible = await dm.send(
        mode === "add"
          ? "Ajout impossible: date complete ou noms deja ajoutes."
          : "Retrait impossible: aucun des prenoms donnes n'est present.",
      );
      scheduleDMMessageDeletion([...flowMessages, impossible], DM_FLOW_DELETE_MS);
      return;
    }

    if (mode === "add") {
      queueInviteReminder(user.id, mutationResult.changed);
    }

    const done = await dm.send(
      mode === "add"
        ? `Ajout manuel confirme: ${mutationResult.changed.join(", ")} sur ${mutationResult.label}.`
        : `Retrait manuel confirme: ${mutationResult.changed.join(", ")} sur ${mutationResult.label}.`,
    );
    scheduleDMMessageDeletion([...flowMessages, done], DM_FLOW_DELETE_MS);
  } catch {
    // Ignore DM failures.
  }
}

async function waitForOneDMMessage(dm: DMChannel, userId: string): Promise<Message | null> {
  const collected = await dm.awaitMessages({
    filter: (message) => message.author.id === userId,
    max: 1,
    time: 120000,
    errors: [],
  });

  return collected.first() ?? null;
}

function scheduleDMMessageDeletion(messages: Message[], delayMs: number) {
  const unique = new Map(messages.map((message) => [message.id, message]));

  setTimeout(async () => {
    for (const message of unique.values()) {
      await message.delete().catch(() => {});
    }
  }, delayMs);
}

async function purgeRecentDMMessages(channel: DMChannel, userId: string, limit: number): Promise<number> {
  const recent = await channel.messages.fetch({ limit: DM_CLEANUP_MAX });
  const targets = recent
    .filter((message) => message.author.id === userId || message.author.id === channel.client.user?.id)
    .first(limit);

  let deleted = 0;
  for (const message of targets) {
    await message.delete().then(() => {
      deleted += 1;
    }).catch(() => {});
  }

  return deleted;
}

function normalizeEmoji(value: string): string | null {
  const trimmed = value.trim().toUpperCase();
  const letter = trimmed.length === 1 ? trimmed : null;

  if (letter && letter >= "A" && letter <= "Z") {
    return LETTER_EMOJIS[letter.charCodeAt(0) - 65];
  }

  if (LETTER_EMOJIS.includes(trimmed as (typeof LETTER_EMOJIS)[number])) {
    return trimmed;
  }

  return null;
}

function resolveEventFromDateAnswer(input: string, events: DraftEvent[], block: MonthBlock): DraftEvent | null {
  const raw = input.trim();

  // Accept emoji/letter mapping used in the block.
  const normalizedEmoji = normalizeEmoji(raw);
  if (normalizedEmoji && block.emojiToDates[normalizedEmoji]?.length) {
    const dateKey = block.emojiToDates[normalizedEmoji][0];
    return events.find((event) => event.dateKey === dateKey) ?? null;
  }

  // Accept date formats: JJ/MM, JJ-MM, JJ.MM, optionally with year.
  const match = raw.match(/^(\d{1,2})[\/\-.](\d{1,2})(?:[\/\-.](\d{2,4}))?$/);
  if (!match) {
    return null;
  }

  const day = Number(match[1]);
  const month = Number(match[2]);

  return (
    events.find((event) => {
      const date = new Date(event.dateKey + "T00:00:00");
      return date.getDate() === day && date.getMonth() + 1 === month;
    }) ?? null
  );
}

async function getDisposChannel(client: Client, channelId?: string): Promise<GuildTextBasedChannel | null> {
  if (!channelId) {
    return null;
  }

  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel || !channel.isTextBased()) {
    return null;
  }

  if (!("guildId" in channel) || !channel.guildId) {
    return null;
  }

  if (!("send" in channel) || !("messages" in channel)) {
    return null;
  }

  return channel as GuildTextBasedChannel;
}

async function purgeChannelMessages(channel: GuildTextBasedChannel): Promise<number> {
  let deleted = 0;
  let before: string | undefined;

  while (true) {
    const batch = await channel.messages.fetch({ limit: 100, before });
    if (batch.size === 0) {
      break;
    }

    before = batch.last()?.id;

    for (const msg of batch.values()) {
      await msg.delete().then(() => {
        deleted += 1;
      }).catch(() => {});
    }

    if (batch.size < 100) {
      break;
    }
  }

  return deleted;
}

function groupByMonth(dates: Array<{ key: string; label: string }>) {
  const map = new Map<string, Array<{ key: string; label: string }>>();
  for (const date of dates) {
    const monthKey = date.key.slice(0, 7);
    if (!map.has(monthKey)) {
      map.set(monthKey, []);
    }
    map.get(monthKey)!.push(date);
  }
  return map;
}

function generateUpcomingDates(months: number) {
  const holidays = new Holidays("FR");
  const start = new Date();
  start.setHours(0, 0, 0, 0);

  const end = new Date(start);
  end.setMonth(end.getMonth() + months);

  const keys = new Set<string>();

  for (let cursor = new Date(start); cursor <= end; cursor.setDate(cursor.getDate() + 1)) {
    const day = cursor.getDay();
    const key = toDateKey(cursor);

    if (day === 0 || day === 6) {
      keys.add(key);
      continue;
    }

    if (holidays.isHoliday(new Date(cursor))) {
      keys.add(key);
    }
  }

  return [...keys].sort().map((key) => {
    const [year, month, day] = key.split("-").map(Number);
    const date = new Date(year, month - 1, day);
    return {
      key,
      label: date.toLocaleDateString("fr-FR", {
        weekday: "short",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
      }),
    };
  });
}

function pad2(value: number): string {
  return value.toString().padStart(2, "0");
}

function toDateKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function splitCsv(input: string): string[] {
  return [...new Set(input.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean))];
}

async function moveEventToDraftChannel(client: Client, event: DraftEvent, draftChannelId?: string) {
  if (event.movedToDraft || !draftChannelId) {
    return;
  }

  const channel = await getDisposChannel(client, draftChannelId);
  if (!channel) {
    return;
  }

  const participants = event.participants.map((id) => `<@${id}>`);
  const everyone = [...participants, ...event.manualNames].join(" | ");

  await channel.send({
    embeds: [
      new EmbedBuilder()
        .setTitle(`Draft valide - ${event.label}`)
        .setDescription(`Date completee (${MAX_PARTICIPANTS}/8).\nPresents: ${everyone}`)
        .setColor(0x2e86c1),
    ],
  });

  event.movedToDraft = true;

  if (!event.poll) {
    event.poll = {
      extensionOptions: ["A definir", "Modern Horizons 3", "Ravnica Remastered"],
      locationOptions: ["Chez Alex", "Boutique", "A definir"],
      extensionVotes: {},
      locationVotes: {},
      draftChannelId,
    };
  }

  await publishOrRefreshPollMessages(client, event, draftChannelId);
}

async function publishOrRefreshPollMessages(client: Client, event: DraftEvent, draftChannelId?: string) {
  if (!event.poll || !draftChannelId) {
    return;
  }

  const channel = await getDisposChannel(client, draftChannelId);
  if (!channel) {
    return;
  }

  const extPayload = buildPollPayload(event, "extension");
  const locPayload = buildPollPayload(event, "location");

  if (event.poll.extensionMessageId) {
    const msg = await channel.messages.fetch(event.poll.extensionMessageId).catch(() => null);
    if (msg) {
      await msg.edit(extPayload);
    } else {
      const sent = await channel.send(extPayload);
      event.poll.extensionMessageId = sent.id;
    }
  } else {
    const sent = await channel.send(extPayload);
    event.poll.extensionMessageId = sent.id;
  }

  if (event.poll.locationMessageId) {
    const msg = await channel.messages.fetch(event.poll.locationMessageId).catch(() => null);
    if (msg) {
      await msg.edit(locPayload);
    } else {
      const sent = await channel.send(locPayload);
      event.poll.locationMessageId = sent.id;
    }
  } else {
    const sent = await channel.send(locPayload);
    event.poll.locationMessageId = sent.id;
  }
}

function buildPollPayload(event: DraftEvent, mode: "extension" | "location") {
  if (!event.poll) {
    throw new Error("Poll configuration is required.");
  }

  const options = mode === "extension" ? event.poll.extensionOptions : event.poll.locationOptions;
  const votes = mode === "extension" ? event.poll.extensionVotes : event.poll.locationVotes;
  const label = mode === "extension" ? "Extension" : "Lieu";
  const customId = mode === "extension" ? `voteext:${event.dateKey}` : `voteloc:${event.dateKey}`;

  const counts = new Map<string, number>();
  for (const option of options) {
    counts.set(option, 0);
  }

  for (const votedOption of Object.values(votes)) {
    counts.set(votedOption, (counts.get(votedOption) ?? 0) + 1);
  }

  const lines = options.map((option) => `- ${option}: ${counts.get(option) ?? 0} vote(s)`);

  const embed = new EmbedBuilder()
    .setTitle(`Vote ${label} - ${event.label}`)
    .setDescription(lines.join("\n"))
    .setColor(0x884ea0)
    .setFooter({ text: `Date: ${event.dateKey}` });

  const select = {
    custom_id: customId,
    placeholder: `Choisir ${label.toLowerCase()}`,
    options: options.map((option) => ({ label: option, value: option })),
    type: 3,
  };

  return {
    embeds: [embed],
    components: [{ type: 1, components: [select] }],
  };
}

async function handleVoteSelect(interaction: StringSelectMenuInteraction, mode: "extension" | "location") {
  const prefix = mode === "extension" ? "voteext:" : "voteloc:";
  const dateKey = interaction.customId.slice(prefix.length);
  const picked = interaction.values[0];

  const updated = await mutateState(async (state) => {
    const event = state.events[dateKey];
    if (!event?.poll) {
      return false;
    }

    if (mode === "extension") {
      event.poll.extensionVotes[interaction.user.id] = picked;
    } else {
      event.poll.locationVotes[interaction.user.id] = picked;
    }

    await publishOrRefreshPollMessages(interaction.client, event, event.poll.draftChannelId);
    return true;
  });

  if (!updated) {
    await interaction.reply({ content: "Vote non configure pour cette date.", ephemeral: true });
    return;
  }

  await interaction.reply({ content: `Vote enregistre: ${picked}`, ephemeral: true });
}

function queueInviteReminder(userId: string, names: string[]) {
  if (names.length === 0) {
    return;
  }

  const existing = reminderBatches.get(userId);
  if (existing) {
    for (const name of names) {
      existing.names.add(name);
    }
    return;
  }

  const batch: ReminderBatch = {
    names: new Set(names),
    timeout: setTimeout(async () => {
      reminderBatches.delete(userId);
      try {
        const client = globalThis.__draftPlanClient as Client | undefined;
        if (!client) {
          return;
        }

        const user = await client.users.fetch(userId);
        const list = [...batch.names].join(", ");
        await user.send(
          `Tu as ajoute manuellement: ${list}. Pense a inviter ces personnes sur le serveur Discord si besoin.`,
        );
      } catch {
        // Ignore DM errors.
      }
    }, REMINDER_DELAY_MS),
  };

  reminderBatches.set(userId, batch);
}

async function ackWithAutoDelete(interaction: ChatInputCommandInteraction, content: string) {
  await interaction.reply({ content, fetchReply: true });
  await deleteInteractionReplyAfter(interaction, ACK_DELETE_MS);
}

async function deleteInteractionReplyAfter(interaction: ChatInputCommandInteraction, delayMs: number) {
  setTimeout(async () => {
    try {
      const reply = await interaction.fetchReply();
      await reply.delete();
    } catch {
      // Ignore deletion errors.
    }
  }, delayMs);
}

declare global {
  // eslint-disable-next-line no-var
  var __draftPlanClient: Client | undefined;
}



