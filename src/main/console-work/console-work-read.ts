// Reads what this computer's bots are doing for Kairo Cloud's console, from the records its own views use.
import type { Bot } from '../../shared/bot-types'
import {
  BOT_ITEM_LIMITS,
  BOT_ITEM_OPEN_STATUSES,
  isBotItemSnoozed
} from '../../shared/bots/bot-items'
import { BoundedMap } from '../../shared/collections/bounded-map'
import { getWorkspaceAttachments } from '../../shared/workspace-attachments/workspace-attachments'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { BotItemRecord } from '../bots/bot-items-schema'
import type { BotItemsRemote } from '../bots/bot-items-ops'
import {
  WORK_LIMITS,
  type WorkBotState,
  type WorkItemRecord,
  type WorkRecord
} from '../../../cloud/packages/connector-contract/src/work-messages'
import { readConsoleDispatch, readConsoleObjectives } from './console-work-orchestration'
import {
  CONSOLE_CLOSED_WORK_MS,
  consoleItemRecord,
  consoleObjectiveRecords,
  type ConsoleDispatchFacts
} from './console-work-records'

const OPEN_ITEMS_MAX = 200
const DISPATCH_FACTS_MAX = 2_000

type ReadRuntime = Pick<
  OrcaRuntimeService,
  'bots' | 'botItems' | 'botChatTreeIndex' | 'getAgentStatusSnapshotFn' | 'getOrchestrationDb'
>

export function consoleWorkReader(
  runtime: ReadRuntime,
  store: Pick<RuntimeStore, 'getWorktreeMeta'>
): () => Promise<WorkRecord[]> {
  const dispatchFacts = new BoundedMap<string, ConsoleDispatchFacts>({
    maxEntries: DISPATCH_FACTS_MAX
  })
  const factsOf = (dispatchId: string): ConsoleDispatchFacts | undefined => {
    const kept = dispatchFacts.get(dispatchId)
    if (kept) {
      return kept
    }
    const row = readConsoleDispatch(runtime.getOrchestrationDb(), dispatchId)
    if (!row) {
      return undefined
    }
    const facts = {
      title: row.title,
      issue: row.worktreeId ? miotsuIssueOf(store, row.worktreeId) : null
    }
    // A worker gets its worktree after it starts, so only a placed one is kept.
    if (row.worktreeId) {
      dispatchFacts.set(dispatchId, facts)
    }
    return facts
  }

  const itemsOf = async (items: BotItemsRemote, bot: Bot): Promise<WorkItemRecord[]> => {
    const now = Date.now()
    // Null people: the owner's own items. What teammates ask of a shared bot isn't the owner's to show.
    const scope = { botId: bot.id, actsForAccounts: null, skipCounts: true }
    const listed: BotItemRecord[] = []
    let cursor: { at: number; number: number } | undefined
    while (listed.length < OPEN_ITEMS_MAX) {
      const limit = Math.min(BOT_ITEM_LIMITS.listPageMax, OPEN_ITEMS_MAX - listed.length)
      const page = await items.list({
        ...scope,
        statuses: BOT_ITEM_OPEN_STATUSES,
        limit,
        ...(cursor ? { cursor } : {})
      })
      listed.push(...page.items)
      const last = page.items.at(-1)
      if (!last || page.items.length < limit) {
        break
      }
      cursor = { at: last.lastActivityAt, number: last.number }
    }
    const closed = await items.list({
      ...scope,
      statuses: ['done', 'canceled'],
      limit: BOT_ITEM_LIMITS.listPageMax
    })
    const shown = [
      // The owner put a snoozed item out of sight, here as in Items.
      ...listed.filter((item) => !isBotItemSnoozed(item, now)),
      ...closed.items.filter((item) => (item.closedAt ?? 0) > now - CONSOLE_CLOSED_WORK_MS)
    ]
    const views = await runtime.botItems.views(shown, true)
    return views.map((view) => consoleItemRecord(view, factsOf))
  }

  return async () => {
    const bots = runtime.bots.enabled() ? runtime.bots.list() : []
    const items = bots.length > 0 ? await runtime.botItems.existingStore(false) : null
    const activity = agentActivityByBot(runtime)
    const records: WorkRecord[] = []
    for (const bot of bots) {
      const own = items ? await itemsOf(items, bot) : []
      records.push(
        {
          kind: 'bot',
          id: `bot:${bot.id}`,
          cause: { kind: 'bot', id: bot.id },
          name: bot.name.slice(0, WORK_LIMITS.title),
          state: botState(bot, own, activity.get(bot.id))
        },
        ...own
      )
    }
    const closedAfter = Date.now() - CONSOLE_CLOSED_WORK_MS
    for (const { objective, tasks } of readConsoleObjectives(
      runtime.getOrchestrationDb(),
      closedAfter
    )) {
      records.push(...consoleObjectiveRecords(objective, tasks))
    }
    return records.filter(
      (record) => record.kind === 'bot' || (record.closedAt ?? Infinity) > closedAfter
    )
  }
}

function botState(
  bot: Bot,
  items: readonly WorkItemRecord[],
  activity: 'working' | 'needs_you' | undefined
): WorkBotState {
  if (activity === 'needs_you' || items.some((item) => item.state === 'needs_you')) {
    return 'needs_you'
  }
  return activity ?? (bot.paused ? 'paused' : 'available')
}

function agentActivityByBot(
  runtime: Pick<ReadRuntime, 'botChatTreeIndex' | 'getAgentStatusSnapshotFn'>
): Map<string, 'working' | 'needs_you'> {
  const byBot = new Map<string, 'working' | 'needs_you'>()
  for (const row of runtime.getAgentStatusSnapshotFn?.() ?? []) {
    const botId =
      row.state === 'done' ? null : (runtime.botChatTreeIndex?.botOfPane(row.paneKey) ?? null)
    if (botId && byBot.get(botId) !== 'needs_you') {
      byBot.set(botId, row.state === 'working' ? 'working' : 'needs_you')
    }
  }
  return byBot
}

function miotsuIssueOf(
  store: Pick<RuntimeStore, 'getWorktreeMeta'>,
  worktreeId: string
): WorkItemRecord['issue'] | null {
  const meta = store.getWorktreeMeta(worktreeId)
  const attached = meta
    ? getWorkspaceAttachments(meta).find(
        (entry) => entry.provider === 'miotsu' && entry.type === 'issue'
      )
    : undefined
  const key = attached?.miotsuIdentifier ?? attached?.identifier
  return attached && key
    ? {
        key,
        ...(attached.title ? { title: attached.title.slice(0, WORK_LIMITS.title) } : {}),
        ...(attached.url ? { url: attached.url } : {})
      }
    : null
}
