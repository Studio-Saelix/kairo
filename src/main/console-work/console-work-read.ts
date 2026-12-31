// Reads what this computer's bots are doing for Kairo Cloud's console, from the records its own views use.
import type { Bot } from '../../shared/bot-types'
import {
  BOT_ITEM_LIMITS,
  BOT_ITEM_OPEN_STATUSES,
  botItemLinksOnePerChain,
  isBotItemSnoozed
} from '../../shared/bots/items/bot-items'
import { BoundedMap } from '../../shared/collections/bounded-map'
import { getMiotsuIssueService } from '../miotsu/issues/miotsu-issue-service'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { BotItemRecord } from '../bots/items/bot-items-schema'
import type { BotItemsRemote } from '../bots/items/bot-items-ops'
import {
  WORK_LIMITS,
  type WorkBotRecord,
  type WorkBotState,
  type WorkItemRecord
} from '../../../cloud/packages/connector-contract/src/work-messages'
import { consoleActedAt } from './console-work-acted'
import { CONSOLE_TOOLS, ConsoleIssues, type ConsoleIssueLink } from './console-work-issues'
import { linkedIssueOf, linkedIssueSource, type IssuePlace } from './console-work-linked-issues'
import { ConsoleMiotsuIssues } from './console-work-miotsu-issues'
import { readConsoleDispatch, readConsoleObjectives } from './console-work-orchestration'
import { consolePullRequests, type ConsolePullRequests } from './console-work-pull-requests'
import { replaceConsolePullWork, type ConsolePullWork } from './console-work-pull-cache'
import {
  CONSOLE_CLOSED_WORK_MS,
  consoleItemRecord,
  consoleObjectiveRecords,
  pullRequestsOf,
  type ConsoleDispatchFacts
} from './console-work-records'

const OPEN_ITEMS_MAX = 200
const DISPATCH_FACTS_MAX = 2_000

type Dispatch = ConsoleDispatchFacts & {
  issueLink: ConsoleIssueLink | null
  place: IssuePlace | null
  worktreeId: string | null
}

type ReadRuntime = Pick<
  OrcaRuntimeService,
  'getRepoIssue' | 'linearGetIssue' | 'jiraLookupIssueSummary'
> & {
  parts: {
    bots: {
      records: OrcaRuntimeService['parts']['bots']['records']
      botItems: OrcaRuntimeService['parts']['bots']['botItems']
      botChatTreeIndex: OrcaRuntimeService['parts']['bots']['botChatTreeIndex']
    }
    host: Pick<OrcaRuntimeService['parts']['host'], 'getAgentStatusSnapshotFn'>
    orchestration: Pick<OrcaRuntimeService['parts']['orchestration'], 'getOrchestrationDb'>
  }
}

export function consoleWorkReader(
  runtime: ReadRuntime,
  store: Pick<RuntimeStore, 'getWorktreeMeta' | 'getGitHubCache'> &
    Parameters<typeof linkedIssueSource>[1],
  changed: () => void
): () => Promise<(WorkBotRecord | WorkItemRecord)[]> {
  const issues = new ConsoleIssues(changed, Date.now, consoleActedAt)
  const miotsu = new ConsoleMiotsuIssues({
    getIssue: (args) => getMiotsuIssueService().getIssue(args),
    getProject: (args) => getMiotsuIssueService().getProject(args)
  })
  const source = linkedIssueSource(runtime, store, (ref) => miotsu.linkOf(ref))
  // Neither a Dispatch's title nor its issue changes over its life; how the issue stands does.
  const dispatches = new BoundedMap<string, Dispatch>({ maxEntries: DISPATCH_FACTS_MAX })
  const dispatchOf = (dispatchId: string): Dispatch | undefined => {
    const kept = dispatches.get(dispatchId)
    if (kept) {
      return kept
    }
    const row = readConsoleDispatch(runtime.parts.orchestration.getOrchestrationDb(), dispatchId)
    if (!row) {
      return undefined
    }
    const found = row.worktreeId ? linkedIssueOf(store, source, row.worktreeId) : null
    const dispatch = {
      title: row.title,
      issue: found?.issue ?? null,
      issueLink: found?.link ?? null,
      place: found?.place ?? null,
      worktreeId: row.worktreeId
    }
    // A worker gets its worktree after it starts, so only a placed one is kept.
    if (row.worktreeId) {
      dispatches.set(dispatchId, dispatch)
    }
    return dispatch
  }
  const factsOf = (
    dispatchId: string,
    closedAt: number | null
  ): ConsoleDispatchFacts | undefined => {
    const dispatch = dispatchOf(dispatchId)
    const read = dispatch?.issueLink ? issues.read(dispatch.issueLink, closedAt) : null
    return dispatch && { title: dispatch.title, issue: read ?? dispatch.issue }
  }

  const itemsOf = async (
    items: BotItemsRemote,
    bot: Bot,
    pullRequest: ConsolePullRequests,
    pullWork: Map<string, ConsolePullWork>
  ): Promise<WorkItemRecord[]> => {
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
    const views = await runtime.parts.bots.botItems.views(shown, true)
    return views.map((view) => {
      const placed = botItemLinksOnePerChain(view.links)
        .filter((link) => link.kind === 'dispatch')
        .map((link) => dispatchOf(link.latest ?? link.ref))
        .filter((dispatch): dispatch is Dispatch => dispatch !== undefined)
      const linked = placed.find((dispatch) => dispatch.place !== null)
      pullWork.set(`item:${view.uid}`, {
        pullRequests: pullRequestsOf(view, (known) => known).map(({ url }) => url),
        issue: linked?.issue && linked.place ? { known: linked.issue, place: linked.place } : null,
        worktreeId:
          placed.flatMap((dispatch) => (dispatch.worktreeId ? [dispatch.worktreeId] : [])).at(-1) ??
          null
      })
      return consoleItemRecord(
        view,
        (dispatchId) => factsOf(dispatchId, view.closedAt),
        pullRequest
      )
    })
  }

  return async () => {
    const bots = runtime.parts.bots.records.enabled() ? runtime.parts.bots.records.list() : []
    const items = bots.length > 0 ? await runtime.parts.bots.botItems.existingStore(false) : null
    const activity = agentActivityByBot(runtime)
    const pullRequest = consolePullRequests(store.getGitHubCache().pr)
    const records: (WorkBotRecord | WorkItemRecord)[] = []
    const pullWork = new Map<string, ConsolePullWork>()
    for (const bot of bots) {
      const own = items ? await itemsOf(items, bot, pullRequest, pullWork) : []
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
      runtime.parts.orchestration.getOrchestrationDb(),
      closedAfter
    )) {
      for (const task of tasks) {
        pullWork.set(`task:${task.id}`, {
          pullRequests: task.pullRequests.map(({ url }) => url),
          issue: task.issueRef
            ? {
                known: { key: task.issueKey ?? '' },
                place: { tool: CONSOLE_TOOLS.miotsu.id, ref: task.issueRef }
              }
            : null,
          worktreeId: task.worktreeId
        })
      }
      records.push(
        ...consoleObjectiveRecords(
          objective,
          tasks,
          (task) =>
            task.issueRef ? issues.read(miotsu.linkOf(task.issueRef), task.completedAt) : null,
          pullRequest
        )
      )
    }
    const kept = records.filter(
      (record) => record.kind === 'bot' || (record.closedAt ?? Infinity) > closedAfter
    )
    const shown = new Set(kept.map((record) => record.id))
    for (const id of pullWork.keys()) {
      if (!shown.has(id)) {
        pullWork.delete(id)
      }
    }
    replaceConsolePullWork(pullWork)
    return kept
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

function agentActivityByBot(runtime: ReadRuntime): Map<string, 'working' | 'needs_you'> {
  const byBot = new Map<string, 'working' | 'needs_you'>()
  for (const row of runtime.parts.host.getAgentStatusSnapshotFn?.() ?? []) {
    const botId =
      row.state === 'done'
        ? null
        : (runtime.parts.bots.botChatTreeIndex?.botOfPane(row.paneKey) ?? null)
    if (botId && byBot.get(botId) !== 'needs_you') {
      byBot.set(botId, row.state === 'working' ? 'working' : 'needs_you')
    }
  }
  return byBot
}
