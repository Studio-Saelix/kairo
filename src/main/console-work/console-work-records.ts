// A bot's items and Miotsu objectives as Kairo Cloud's console may show them (ADR-0012): titles, states
// and open questions. Prompts, reports, code and tool output never pass through here.
import {
  botItemLinksOnePerChain,
  botItemPrUrl,
  type BotItem
} from '../../shared/bots/items/bot-items'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import {
  WORK_LIMITS,
  WorkRecordSchema,
  type WorkItemRecord,
  type WorkPullRequest,
  type WorkQuestion,
  type WorkRecord,
  type WorkState
} from '../../../cloud/packages/connector-contract/src/work-messages'
import type { ConsoleObjectiveRow, ConsoleObjectiveTaskRow } from './console-work-orchestration'
import { CONSOLE_TOOLS } from './console-work-issues'
import type { ConsolePullRequests } from './console-work-pull-requests'

export const CONSOLE_CLOSED_WORK_MS = 7 * 24 * 60 * 60_000
// Under the cloud's 1 MiB request cap, with room for the report around the records.
const MAX_RECORD_BYTES = 900_000

/** What a linked Dispatch adds to its item. */
export type ConsoleDispatchFacts = {
  /** Null when the Task has no title of its own, since the stand-in is the first line of its prompt. */
  title: string | null
  issue: WorkItemRecord['issue'] | null
}

export const oneLine = (text: string, limit: number): string =>
  sliceAtCodeUnitLimit(text.replace(/\s+/g, ' ').trim(), limit)

const named = (id: string, name: string | null): { id: string; name?: string } => ({
  id,
  ...(name ? { name: oneLine(name, WORK_LIMITS.title) } : {})
})

const STEP_STATES: Partial<Record<string, WorkState>> = {
  working: 'working',
  completed: 'done',
  failed: 'failed',
  stopped: 'canceled'
}

function recommendedOf(replies: readonly { recommended: boolean }[]): { recommended?: number } {
  const recommended = replies.findIndex((reply) => reply.recommended)
  return recommended !== -1 && recommended < WORK_LIMITS.options ? { recommended } : {}
}

function questionOf({ question }: BotItem): WorkQuestion | null {
  if (!question) {
    return null
  }
  const parts = (question.decisions ?? []).slice(0, WORK_LIMITS.questionParts).map((decision) => ({
    prompt: sliceAtCodeUnitLimit(decision.question, WORK_LIMITS.prompt),
    options: decision.replies
      .slice(0, WORK_LIMITS.options)
      .map((reply) => sliceAtCodeUnitLimit(reply.label, WORK_LIMITS.option)),
    ...recommendedOf(decision.replies),
    ...(decision.multi ? { multi: true as const } : {})
  }))
  const text = parts.length > 0 ? (question.gist ?? '') : question.text
  return {
    id: question.eventId,
    text: sliceAtCodeUnitLimit(text, WORK_LIMITS.questionText),
    parts,
    ...(question.decisions?.length && question.decisions.every((decision) => decision.undoable)
      ? { undoable: true as const }
      : {})
  }
}

export function pullRequestsOf(
  item: Pick<BotItem, 'links'>,
  pullRequest: ConsolePullRequests
): WorkPullRequest[] {
  const byUrl = new Map<string, WorkPullRequest>()
  for (const link of item.links) {
    const pr = link.kind === 'pr' || link.kind === 'dispatch' ? link.pr : null
    const url = pr?.shown ? pr.url : link.kind === 'pr' ? botItemPrUrl(link.ref) : null
    if (url) {
      byUrl.set(
        url,
        pullRequest(pr?.shown ? { ref: pr.ref, url, state: pr.state } : { ref: link.ref, url })
      )
    }
  }
  return [...byUrl.values()].slice(0, WORK_LIMITS.links)
}

export function consoleItemRecord(
  item: BotItem,
  factsOf: (dispatchId: string) => ConsoleDispatchFacts | undefined,
  pullRequest: ConsolePullRequests
): WorkItemRecord {
  const workers = botItemLinksOnePerChain(item.links).flatMap((link) =>
    link.kind === 'dispatch' ? [link] : []
  )
  const steps = workers.flatMap((worker) => {
    const state = STEP_STATES[worker.state]
    const title = factsOf(worker.latest ?? worker.ref)?.title
    return state
      ? [
          {
            state,
            ...(title ? { title: oneLine(title, WORK_LIMITS.title) } : {}),
            ...(worker.agent ? { agent: worker.agent } : {})
          }
        ]
      : []
  })
  const issue = workers.map((worker) => factsOf(worker.latest ?? worker.ref)?.issue).find(Boolean)
  const question = item.status === 'needs_you' ? questionOf(item) : null
  const pullRequests = pullRequestsOf(item, pullRequest)
  const maker = item.madeBy ?? item.owner
  const handedBy = item.madeBy && item.madeBy.botId !== item.owner.botId ? item.madeBy.name : null
  return {
    kind: 'item',
    id: `item:${item.uid}`,
    cause: { kind: 'bot', ...named(maker.botId, maker.name) },
    number: item.number,
    title: oneLine(item.title, WORK_LIMITS.title),
    state: item.status,
    botId: item.owner.botId,
    ...(handedBy ? { handedBy: oneLine(handedBy, WORK_LIMITS.title) } : {}),
    ...(item.status === 'waiting' && item.wait?.text.trim()
      ? { waitsFor: oneLine(item.wait.text, WORK_LIMITS.waitsFor) }
      : {}),
    ...(steps.length > 0 ? { steps: steps.slice(-WORK_LIMITS.steps) } : {}),
    ...(pullRequests.length > 0 ? { pullRequests } : {}),
    ...(issue ? { issue } : {}),
    ...(question ? { question } : {}),
    createdAt: item.createdAt,
    changedAt: item.lastActivityAt,
    ...(item.closedAt === null ? {} : { closedAt: item.closedAt })
  }
}

const OBJECTIVE_STATES: Partial<Record<string, WorkState>> = {
  available: 'planned',
  claimed: 'planned',
  executing: 'working',
  stale: 'waiting',
  completed: 'done',
  failed: 'failed',
  cancelled: 'canceled'
}
const CLOSED: ReadonlySet<WorkState> = new Set(['done', 'failed', 'canceled'])

function objectiveState(row: ConsoleObjectiveRow): WorkState {
  const state = OBJECTIVE_STATES[row.status] ?? 'waiting'
  return row.isPaused && !CLOSED.has(state) ? 'waiting' : state
}

function taskState(task: ConsoleObjectiveTaskRow): WorkState {
  switch (task.status) {
    case 'completed':
      // Its worker is done, but Kairo is still checking the result.
      return task.gate === null || task.gate === 'passed' ? 'done' : 'working'
    case 'dispatched':
      return 'working'
    case 'ready':
      return 'planned'
    case 'failed':
      return 'failed'
    default:
      return 'waiting'
  }
}

export function consoleObjectiveRecords(
  row: ConsoleObjectiveRow,
  tasks: readonly ConsoleObjectiveTaskRow[],
  issueOf: (task: ConsoleObjectiveTaskRow) => WorkItemRecord['issue'] | null,
  pullRequest: ConsolePullRequests
): WorkItemRecord[] {
  const cause = { kind: 'person' as const, id: row.principalId }
  const state = objectiveState(row)
  const id = `objective:${row.runId}`
  const closed = (state: WorkState, at: number) => (CLOSED.has(state) ? { closedAt: at } : {})
  return [
    {
      kind: 'objective',
      id,
      cause,
      tool: CONSOLE_TOOLS.miotsu,
      title: oneLine(row.title, WORK_LIMITS.title) || row.objectiveId,
      state,
      ...(row.isPaused && state === 'waiting' ? { waitsFor: 'Paused in Kairo' } : {}),
      createdAt: row.createdAt,
      changedAt: row.changedAt,
      ...closed(state, row.changedAt)
    },
    ...tasks.map((task): WorkItemRecord => {
      const own = taskState(task)
      const changedAt = task.completedAt ?? task.startedAt ?? task.createdAt
      const after = task.deps.slice(0, WORK_LIMITS.links).map((dep) => `task:${dep}`)
      const waitsOn = own === 'waiting' ? after : []
      const issue =
        issueOf(task) ?? (task.issueKey ? { key: task.issueKey, tool: CONSOLE_TOOLS.miotsu } : null)
      const pullRequests = task.pullRequests.slice(0, WORK_LIMITS.links).map(pullRequest)
      return {
        kind: 'task',
        id: `task:${task.id}`,
        parentId: id,
        cause,
        title: oneLine(task.title ?? 'Untitled step', WORK_LIMITS.title),
        state: own,
        ...(issue ? { issue } : {}),
        ...(pullRequests.length > 0 ? { pullRequests } : {}),
        ...(waitsOn.length > 0 ? { waitsOn } : {}),
        ...(after.length > 0 ? { after } : {}),
        createdAt: task.createdAt,
        changedAt,
        // A task stays with its objective: the board shows an open objective's finished steps too.
        ...(CLOSED.has(state) ? { closedAt: row.changedAt } : {})
      }
    })
  ]
}

const URGENCY: readonly string[] = ['needs_you', 'working', 'waiting', 'planned']

/** The records one report takes, what matters most first, and how many were left out. */
export function fittingConsoleRecords(all: readonly WorkRecord[]): {
  records: WorkRecord[]
  leftOut: number
} {
  const rank = (record: WorkRecord): number => {
    const at = URGENCY.indexOf(record.state)
    return record.kind === 'bot' ? -1 : at === -1 ? URGENCY.length : at
  }
  const records: WorkRecord[] = []
  let bytes = 0
  for (const candidate of [...all].sort((a, b) => rank(a) - rank(b))) {
    // One record the contract refuses would have the cloud refuse the whole report.
    const parsed = WorkRecordSchema.safeParse(candidate)
    if (!parsed.success || records.length === WORK_LIMITS.records) {
      continue
    }
    bytes += Buffer.byteLength(JSON.stringify(parsed.data), 'utf8') + 1
    if (bytes > MAX_RECORD_BYTES) {
      break
    }
    records.push(parsed.data)
  }
  return { records, leftOut: all.length - records.length }
}
