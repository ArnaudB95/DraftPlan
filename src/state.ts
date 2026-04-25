import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

export type MonthBlock = {
  monthKey: string;
  channelId: string;
  messageId: string;
  emojiToDates: Record<string, string[]>;
};

export type DraftEvent = {
  dateKey: string;
  label: string;
  participants: string[];
  manualNames: string[];
  locked: boolean;
  movedToDraft: boolean;
  disposChannelId?: string;
  monthKey?: string;
  poll?: {
    extensionOptions: string[];
    locationOptions: string[];
    extensionVotes: Record<string, string>;
    locationVotes: Record<string, string>;
    extensionMessageId?: string;
    locationMessageId?: string;
    draftChannelId?: string;
  };
};

export type BotState = {
  config: {
    noticeChannelId?: string;
    draftChannelId?: string;
    disposChannelId?: string;
  };
  monthBlocks: Record<string, MonthBlock>;
  events: Record<string, DraftEvent>;
};

const STATE_PATH = resolve(process.cwd(), "data", "bot-state.json");

export async function loadState(): Promise<BotState> {
  try {
    const content = await readFile(STATE_PATH, "utf8");
    const parsed = JSON.parse(content) as Partial<BotState>;
    return {
      config: parsed.config ?? {},
      monthBlocks: parsed.monthBlocks ?? {},
      events: parsed.events ?? {},
    };
  } catch {
    return { config: {}, monthBlocks: {}, events: {} };
  }
}

export async function saveState(state: BotState): Promise<void> {
  await mkdir(dirname(STATE_PATH), { recursive: true });
  await writeFile(STATE_PATH, JSON.stringify(state, null, 2), "utf8");
}
