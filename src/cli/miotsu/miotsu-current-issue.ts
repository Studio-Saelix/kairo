import type { RuntimeWorktreeRecord } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import type { MiotsuIssueGetResult } from '../../shared/miotsu/miotsu-issue-types'
import {
  readMiotsuWorkspaceLink,
  updateMiotsuWorkspaceLink
} from '../../shared/miotsu/miotsu-workspace-link'
import { reconcileMiotsuWorkspaceLink } from '../../shared/miotsu/miotsu-workspace-reconcile'
import { resolveCurrentWorktreeSelector } from '../workspace-selection/workspace-selector'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

export type CurrentMiotsuIssue = Readonly<{
  issueId: string
  installationId: string
  apiOrigin: string
  identifier: string
  notice?: string
}>

/**
 * Resolves `--current` from the workspace's stored durable id after a restart. A moved identifier is
 * written back once so it is reported a single time; a missing id fails with an actionable message.
 */
export async function resolveCurrentMiotsuIssue(
  client: RuntimeClient,
  cwd: string
): Promise<CurrentMiotsuIssue> {
  const selector = await resolveCurrentWorktreeSelector(cwd, client)
  const shown = await client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', {
    worktree: selector,
    matchFolderWorkspaces: true
  })
  const worktree = shown.result.worktree
  const link = readMiotsuWorkspaceLink(worktree)
  if (!link) {
    throw new RuntimeClientError(
      'miotsu_issue_required',
      'The current workspace is not linked to a Miotsu issue. Pass an issue id or link one first.'
    )
  }

  const result = (
    await client.call<MiotsuIssueGetResult>('miotsu.issue.get', {
      issue: link.issueId,
      installationId: link.installationId,
      apiOrigin: link.apiOrigin
    })
  ).result
  const reconciliation = reconcileMiotsuWorkspaceLink(link, result)
  if (reconciliation.status === 'broken') {
    throw new RuntimeClientError('miotsu_link_broken', reconciliation.message)
  }
  if (reconciliation.status === 'unavailable') {
    throw new RuntimeClientError(
      reconciliation.error?.code ?? 'miotsu_link_unavailable',
      reconciliation.message
    )
  }
  if (reconciliation.status === 'moved') {
    const update = updateMiotsuWorkspaceLink(worktree, reconciliation.link)
    await client.call('worktree.set', {
      worktree: `id:${worktree.id}`,
      ...update
    })
    return {
      issueId: link.issueId,
      installationId: link.installationId,
      apiOrigin: link.apiOrigin,
      identifier: reconciliation.link.identifier,
      notice: reconciliation.notice
    }
  }
  return {
    issueId: link.issueId,
    installationId: link.installationId,
    apiOrigin: link.apiOrigin,
    identifier: reconciliation.link.identifier
  }
}
