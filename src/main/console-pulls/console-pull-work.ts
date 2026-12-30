// Which pull requests, issue and workspace a piece of work has, found the way its report finds them, so
// the console can only act on what this computer shows it.
import { botItemLinksOnePerChain } from '../../shared/bots/bot-items'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { WorkIssue } from '../../../cloud/packages/connector-contract/src/work-messages'
import { CONSOLE_TOOLS } from '../console-work/console-work-issues'
import {
  linkedIssueOf,
  type IssuePlace,
  type LinkedIssueSource
} from '../console-work/console-work-linked-issues'
import {
  readConsoleDispatch,
  readConsoleObjectives,
  readConsoleTaskWorktree
} from '../console-work/console-work-orchestration'
import { CONSOLE_CLOSED_WORK_MS, pullRequestsOf } from '../console-work/console-work-records'

export type ConsolePullWork = {
  pullRequests: readonly string[]
  issue: { known: Pick<WorkIssue, 'key'>; place: IssuePlace } | null
  worktreeId: string | null
}

type Runtime = Pick<OrcaRuntimeService, 'bots' | 'botItems' | 'getOrchestrationDb'>

export async function consolePullWork(
  runtime: Runtime,
  store: Pick<RuntimeStore, 'getWorktreeMeta'>,
  source: LinkedIssueSource,
  workId: string
): Promise<ConsolePullWork | null> {
  const id = workId.slice(workId.indexOf(':') + 1)
  if (workId.startsWith('item:')) {
    return itemWork(runtime, store, source, id)
  }
  return workId.startsWith('task:') ? taskWork(runtime, id) : null
}

async function itemWork(
  runtime: Runtime,
  store: Pick<RuntimeStore, 'getWorktreeMeta'>,
  source: LinkedIssueSource,
  uid: string
): Promise<ConsolePullWork | null> {
  const items = await runtime.botItems.existingStore(false)
  const item = await items?.get(uid)
  if (!item || !runtime.bots.list().some((bot) => bot.id === item.ownerBotId)) {
    return null
  }
  const [view] = await runtime.botItems.views([item], true)
  if (!view) {
    return null
  }
  const db = runtime.getOrchestrationDb()
  const worktreeIds = botItemLinksOnePerChain(view.links).flatMap((link) => {
    const worktreeId =
      link.kind === 'dispatch'
        ? readConsoleDispatch(db, link.latest ?? link.ref)?.worktreeId
        : undefined
    return worktreeId ? [worktreeId] : []
  })
  const linked = worktreeIds
    .map((worktreeId) => linkedIssueOf(store, source, worktreeId))
    .find((found) => found !== null)
  return {
    pullRequests: pullRequestsOf(view, (known) => known).map(({ url }) => url),
    issue: linked ? { known: linked.issue, place: linked.place } : null,
    worktreeId: worktreeIds.at(-1) ?? null
  }
}

function taskWork(runtime: Runtime, taskId: string): ConsolePullWork | null {
  const db = runtime.getOrchestrationDb()
  const task = readConsoleObjectives(db, Date.now() - CONSOLE_CLOSED_WORK_MS)
    .flatMap(({ tasks }) => tasks)
    .find((entry) => entry.id === taskId)
  return task
    ? {
        pullRequests: task.pullRequests.map(({ url }) => url),
        issue: task.issueRef
          ? {
              known: { key: task.issueKey ?? '' },
              place: { tool: CONSOLE_TOOLS.miotsu.id, ref: task.issueRef }
            }
          : null,
        worktreeId: readConsoleTaskWorktree(db, taskId)
      }
    : null
}
