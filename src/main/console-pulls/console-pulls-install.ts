import type { ConsoleAction } from '../../../cloud/packages/connector-contract/src/console-action-messages'
import type { ConsoleOutcome } from '../lib/console-action-outcome'
import { refusedBecause } from '../lib/console-action-outcome'
import { consoleActed } from '../console-work/console-work-acted'
import { linkedIssueSource } from '../console-work/console-work-linked-issues'
import { getMiotsuConnectionService } from '../miotsu/credentials/miotsu-service'
import { getMiotsuIssueService } from '../miotsu/issues/miotsu-issue-service'
import { getMiotsuIssueWriteService } from '../miotsu/issues/writes/miotsu-issue-write-service'
import type { Repo } from '#shared/repository/repo-types'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { runBranchAction, type BranchAction } from './console-branch-actions'
import { runIssueAction, type IssueAction } from './console-issue-actions'
import { runPlaceAction, type PlaceAction } from './console-issue-places'
import { consoleIssueTool, type ConsoleIssueToolDeps } from './console-issue-tools'
import { runPullAction, type PullAction } from './console-pull-actions'
import { consolePullWork } from './console-pull-work'

export type ConsolePullsAction = PullAction | BranchAction | IssueAction | PlaceAction

export const isPullsAction = (action: ConsoleAction): action is ConsolePullsAction =>
  /^(pull|branch|issue|places)\./.test(action.do)

/** Pull requests and issues, through the sign-ins this computer has. */
export function consolePulls(
  runtime: OrcaRuntimeService,
  store: Pick<RuntimeStore, 'getWorktreeMeta'> &
    Parameters<typeof linkedIssueSource>[1] & { getRepos: () => readonly Repo[] }
): (action: ConsolePullsAction, deliveryId: string) => Promise<ConsoleOutcome> {
  const miotsu = getMiotsuIssueService()
  // Only linkedIssueOf asks for a link, and nothing here follows it.
  const source = linkedIssueSource(runtime, store, (ref) => ({
    id: ref.issue,
    read: async () => null
  }))
  const miotsuWrites = getMiotsuIssueWriteService()
  const tools: ConsoleIssueToolDeps = { runtime, source, miotsu, miotsuWrites }
  const acted = (repo: string, branch: string | undefined, number: number): void => {
    // Kairo keeps what this reads, and the console's next report takes it from there.
    void (
      branch
        ? runtime.getRepoPRForBranch({
            repoSelector: repo,
            branch,
            linkedPRNumber: number,
            fallbackPRNumber: null,
            acceptMergedFallbackPR: true,
            currentHeadOid: null,
            reason: 'manual',
            userRefresh: true
          })
        : Promise.resolve()
    )
      .catch((error: unknown) => console.warn('[console-pulls] reading it again failed', error))
      .finally(consoleActed)
  }
  return async (action, deliveryId) => {
    if (action.do === 'places.open' || action.do === 'issue.create') {
      return runPlaceAction(
        {
          runtime,
          repos: () => store.getRepos(),
          miotsu,
          miotsuWrites,
          miotsuConnections: async () => {
            const status = await getMiotsuConnectionService().status()
            return status.ok ? status.connections : []
          }
        },
        action,
        deliveryId
      )
    }
    const work = consolePullWork(action.workId)
    if (!work) {
      return refusedBecause('not_found')
    }
    switch (action.do) {
      case 'branch.open':
      case 'pull.create': {
        const projectName = (repoId: string) => store.getRepo(repoId)?.displayName ?? ''
        return runBranchAction({ runtime, projectName, acted }, work, action)
      }
      case 'issue.open':
      case 'issue.move':
      case 'issue.comment':
      case 'issue.link':
        return runIssueAction(
          { toolOf: (place, id) => consoleIssueTool(tools, place, id), moved: consoleActed },
          work,
          action,
          deliveryId
        )
      case 'pull.open':
      case 'pull.comment':
      case 'pull.ready':
      case 'pull.review':
      case 'pull.rerun':
      case 'pull.merge':
        return runPullAction({ runtime, repos: () => store.getRepos(), acted }, work, action)
    }
  }
}
