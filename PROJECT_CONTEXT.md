# DraftPlan - Project Context

Last updated: 2026-04-25
Scope: DraftPlan Discord bot (folder DraftPlan)

## 1) Project purpose
DraftPlan is a Discord bot used to manage draft availability, with emoji-based signups on monthly messages and poll votes for locked dates.

Core goals:
- Publish monthly availability blocks in a dedicated channel
- Let users register/unregister via emoji reactions
- Allow manual add/remove via DM flow (plus/minus reaction)
- Move full dates to a draft channel and run extension/location votes

## 2) Tech stack and runtime
- Language: TypeScript
- Runtime: Node.js >= 20.11
- Main libs:
  - discord.js 14
  - date-holidays
  - dotenv

NPM scripts:
- dev: `tsx watch src/index.ts`
- build: `tsc -p tsconfig.json`
- start: `node dist/index.js`
- deploy:commands: `tsx src/deploy-commands.ts`

## 3) High-level architecture
Main files:
- src/index.ts: bot bootstrap, intents/partials, slash command routing
- src/commands/*.ts: command declarations and delegation
- src/planner.ts: all business logic (reactions, DM flows, blocks, votes)
- src/state.ts: persistent JSON state read/write
- src/deploy-commands.ts: guild command deployment script

Persistence:
- JSON file: data/bot-state.json
- Loaded and saved through src/state.ts

## 4) Environment variables
From .env.example:
- DISCORD_TOKEN
- DISCORD_CLIENT_ID
- DISCORD_GUILD_ID

## 5) Domain model
BotState:
- config:
  - noticeChannelId
  - draftChannelId
  - disposChannelId
- monthBlocks: map monthKey -> MonthBlock
- events: map dateKey -> DraftEvent

MonthBlock:
- monthKey
- channelId
- messageId
- emojiToDates

DraftEvent:
- dateKey, label
- participants: Discord user IDs
- manualNames: plain names added manually
- locked: true when full (8 total)
- movedToDraft: true once moved to draft channel
- disposChannelId, monthKey
- poll (optional): options, votes, poll message ids

## 6) Command surface
Registered commands (src/commands/index.ts):
- /ping
- /configurer-salons
- /publier-dispos
- /configurer-votes
- /vider-dispos
- /ajout-manuel
- /retirer-manuel
- /nettoyer-mp

Notes:
- /retirer-manuel exists, but manual removal can also be done with the minus reaction DM flow.

## 7) Availability flow (business)
1. Admin runs /publier-dispos
2. Bot generates upcoming dates (weekends + FR holidays) for LOOKAHEAD_MONTHS
3. Bot publishes one message per month with:
   - letter reactions for dates
   - plus reaction for manual add via DM
   - minus reaction for manual remove via DM
4. Users react with date emoji to join/leave
5. When a date reaches 8 people total (participants + manualNames):
   - event is locked
   - event is posted in draft channel
   - voting messages are created/refreshed

## 8) Voting flow
Vote UI uses select menus:
- voteext:DATE for extension
- voteloc:DATE for location

Each user has one vote per mode, stored as:
- poll.extensionVotes[userId] = option
- poll.locationVotes[userId] = option

Vote messages are edited in place with updated counts.

## 9) Concurrency and anti-chaos rules
Current protections implemented in src/planner.ts:
- Reaction settle window (REACTION_SETTLE_MS = 450ms)
  - Coalesces rapid add/remove bursts for same message+emoji+user
- Final-state reconciliation
  - Applies signup based on live reaction membership, not raw event order
- Serialized state mutation queue (mutateState)
  - Prevents stale JSON snapshots from overwriting newer updates
- Dedicated reaction processing queue
  - Keeps reaction handling deterministic
- Non-blocking manual DM flow
  - Plus/minus DM flow does not block normal vote processing
- activeManualFlows set
  - Prevents duplicate simultaneous manual DM flow for same user

## 10) Manual DM flow details
Triggers:
- plus reaction: add manual name(s)
- minus reaction: remove manual name(s)

Flow:
- Step 1: pick target date (JJ/MM or letter/emoji)
- Step 2: enter one or more names (CSV)
- Mutation committed via mutateState on latest state
- Month block message refreshed

## 11) Important constants
In src/planner.ts:
- MAX_PARTICIPANTS = 8
- LOOKAHEAD_MONTHS = 2
- REACTION_SETTLE_MS = 450
- ACK_DELETE_MS = 10000
- REMINDER_DELAY_MS = 30000
- DM_CLEANUP_DEFAULT = 20
- DM_CLEANUP_MAX = 50

## 12) Operational checklist
After command/model changes:
1. npm run build
2. npm run deploy:commands
3. restart bot (dev or start)

For existing monthly block messages:
- If new reactions/instructions are added, old messages may need republish/refresh to show them.

## 13) Known risks / future improvements
- Multiple bot processes are not safe with file-based state and in-memory queues.
- move-to-draft is one-way (no reverse flow if participants drop later).
- removeManualNames currently matches case-insensitively but exact spelling variants may still surprise users.
- /retirer-manuel and minus DM flow overlap in purpose; consider keeping one canonical path.

## 14) Change history
### 2026-04-25
- Reduced publishing horizon from 6 months to 2 months.
- Stabilized emoji voting under rapid reaction changes:
  - reaction coalescing
  - final-state reconciliation
  - serialized state mutations
- Fixed queue blocking caused by plus DM flow:
  - moved manual DM flow to non-blocking path
  - added per-user active flow guard
- Added minus reaction manual removal flow in DM (same method as plus).
- Added /retirer-manuel slash command for manual removal as alternate admin path.

## 15) How to keep this file useful
When a significant behavior change lands, append a new entry in section 14 with:
- date
- what changed
- why
- any migration/ops action required
