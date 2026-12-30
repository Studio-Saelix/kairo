// A followed chat as one message to Kairo Cloud's console: its newest items, and how it stands now.
import {
  CONSOLE_CHAT_LIMITS,
  type ConsoleChatItem,
  type ConsoleChatState,
  type ConsoleChatWorker
} from '../../../cloud/packages/connector-contract/src/console-chat-messages'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { BotChatRow } from '../../shared/bots/chats/bot-chat-row'
import { selectStructuredAgentSessionContextUsage } from '../../shared/agent-session/conversation-context/structured-agent-session-context-usage'
import { messageWords } from '../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import {
  agentSessionRewindContextFloor,
  agentSessionRewindTargetIds
} from '../../shared/agent-session/lifecycle/rewind/agent-session-rewind-targets'
import type { AgentSessionOptionsResult } from '../../shared/agent-session/options/protocol/agent-session-options-result'
import type { StructuredAgentSessionState } from '../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import { runningStructuredAgentSessionTurnId } from '../../shared/agent-session/view/structured-agent-session-live-turn'
import type { NativeChatSubagentEntry } from '../../shared/native-chat/native-chat-types'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import { consoleChatItem, consoleName, consoleStepOf } from './console-chat-items'

const LIMITS = CONSOLE_CHAT_LIMITS

/** What a chat's own records don't say. */
export type ConsoleChatFacts = {
  /** Null before the bot's first message: it has no chat yet. */
  chatId: string | null
  title: string | null
  chats: readonly BotChatRow[]
  options: Pick<AgentSessionOptionsResult, 'rewind' | 'contextUsage' | 'current'> | null
}

export type ConsoleChatView = {
  state: ConsoleChatState
  items: ConsoleChatItem[]
}

const cut = (text: string, limit: number): string => sliceAtCodeUnitLimit(text, limit)
const title = (said: string | null): string | null =>
  said === null ? null : cut(said, LIMITS.title)

const WORKER_STATES = {
  working: 'working',
  idle: 'quiet',
  completed: 'done',
  failed: 'failed',
  stopped: 'stopped',
  // Kairo lost sight of it without seeing it end.
  unverifiable: 'quiet'
} as const

function worker(entry: NativeChatSubagentEntry): ConsoleChatWorker {
  const { operation } = entry
  return {
    id: cut(entry.id, LIMITS.id),
    name: consoleName(entry.label).name ?? 'Worker',
    state: WORKER_STATES[entry.state],
    ...(operation && entry.state === 'working'
      ? { doing: consoleStepOf({ name: operation.toolName, input: operation.input }) }
      : {}),
    ...(entry.tokens === undefined ? {} : { tokens: Math.trunc(entry.tokens) }),
    ...(entry.startedAt === undefined ? {} : { startedAt: Math.trunc(entry.startedAt) }),
    ...(entry.settledAt === undefined ? {} : { endedAt: Math.trunc(entry.settledAt) })
  }
}

const isWorking = ({ entry }: { entry: NativeChatSubagentEntry }): boolean =>
  entry.state === 'working'

/** The ones at work in the order they started, then the ones that finished last. */
function workersOf({ subagentRoster }: StructuredAgentSessionState): ConsoleChatWorker[] {
  return [...(subagentRoster?.values() ?? [])]
    .toSorted(
      (a, b) =>
        Number(isWorking(b)) - Number(isWorking(a)) ||
        (a.rosterPosition.sequence - b.rosterPosition.sequence) * (isWorking(a) ? 1 : -1)
    )
    .slice(0, LIMITS.workers)
    .map(({ entry }) => worker(entry))
}

/** A turn's record stands where the turn began, but that it was stopped is said where it ended. */
function stopsWhereTheyEnded(items: readonly AgentJournalRenderItem[]): AgentJournalRenderItem[] {
  const ordered: AgentJournalRenderItem[] = []
  let stopped: { item: AgentJournalRenderItem; from: number } | null = null
  for (const item of items) {
    const turn = readAgentJournalTurn(item.body)
    if (turn && stopped) {
      const next = ordered.findIndex(
        ({ itemId }, index) => index >= (stopped?.from ?? 0) && itemId === turn.userItemId
      )
      ordered.splice(next === -1 ? ordered.length : next, 0, stopped.item)
      stopped = null
    }
    if (turn?.state === 'interrupted') {
      stopped = { item, from: ordered.length }
    } else {
      ordered.push(item)
    }
  }
  return stopped ? [...ordered, stopped.item] : ordered
}

/** The newest items that fit, oldest first. */
function newestItems(chat: StructuredAgentSessionState, targets: ReadonlySet<string>) {
  const items: ConsoleChatItem[] = []
  let room = LIMITS.allBytes
  for (const record of stopsWhereTheyEnded(chat.items).toReversed()) {
    const item = consoleChatItem(record, targets.has(record.itemId))
    if (item === null) {
      continue
    }
    room -= Buffer.byteLength(JSON.stringify(item))
    if (items.length === LIMITS.items || (room < 0 && items.length > 0)) {
      return { items: items.toReversed(), leftOut: true }
    }
    items.push(item)
  }
  return { items: items.toReversed(), leftOut: false }
}

const NO_TARGETS: ReadonlySet<string> = new Set()

function targetsOf(
  chat: StructuredAgentSessionState,
  options: ConsoleChatFacts['options']
): ReadonlySet<string> {
  const support = options?.rewind
  if (!support?.supported) {
    return NO_TARGETS
  }
  const floor = agentSessionRewindContextFloor(chat, options?.contextUsage?.contextFloor)
  return agentSessionRewindTargetIds(chat, floor, support.portable === true)
}

export function consoleChatView(
  chat: StructuredAgentSessionState,
  { chatId, title: name, chats, options }: ConsoleChatFacts
): ConsoleChatView {
  const { items, leftOut } = newestItems(chat, targetsOf(chat, options))
  const turnId = runningStructuredAgentSessionTurnId(chat)
  const turn = chat.latestTurn?.turn
  const usage = selectStructuredAgentSessionContextUsage(
    chat.items,
    options?.contextUsage,
    chat.epoch,
    chat.liveContextUsage
  )
  return {
    items,
    state: {
      chatId,
      title: title(name),
      epoch: chat.epoch,
      turn:
        turnId === null
          ? null
          : {
              id: turnId,
              startedAt: Math.trunc(turn?.startedAt ?? chat.latestTurn?.observedAt ?? Date.now())
            },
      goesBack: options?.rewind?.supported === true,
      model: consoleName(options?.current.reportedModel ?? options?.current.model).name ?? null,
      context:
        usage === null
          ? null
          : {
              percent: Math.max(0, usage.percentage),
              ...(usage.windowTokens === null ? {} : { window: Math.trunc(usage.windowTokens) })
            },
      workers: workersOf(chat),
      queued: (chat.queuedMessages ?? [])
        // Mail from other agents waits here too; the console only shows what a person wrote.
        .filter(({ body }) => body.from === undefined && !body.origin)
        .slice(0, LIMITS.queued)
        .map(({ messageId, body }) => ({
          id: messageId,
          text: cut(messageWords(body), LIMITS.queuedText)
        })),
      chats: chats
        // A teammate's own chat with the bot stays between the two of them.
        .filter(({ homeOf }) => homeOf === undefined || homeOf === 'owner')
        .slice(0, LIMITS.chats)
        .map((row) => ({
          id: row.id,
          title: title(row.title),
          at: Math.trunc(row.lastActivityAt),
          home: row.home
        })),
      hasOlder: chat.hasOlder || leftOut
    }
  }
}
