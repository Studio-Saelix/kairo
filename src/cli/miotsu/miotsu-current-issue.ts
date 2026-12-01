import type { RuntimeWorktreeRecord } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import type { MiotsuIssueGetResult } from '../../shared/miotsu/miotsu-issue-types'
import {
  readMiotsuWorkspaceLink,
  updateMiotsuWorkspaceLink,
  type MiotsuWorkspaceLink
} from '../../shared/miotsu/miotsu-workspace-link'
import { miotsuIssueWebUrl } from '../../shared/new-workspace/workspace-source'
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
  if (!result.ok) {
    if (result.error.status === 404 || result.error.code === 'not_visible') {
      throw new RuntimeClientError(
        'miotsu_link_broken',
        `The linked Miotsu issue ${link.identifier} (id ${link.issueId}) no longer exists or is not visible. Link a different issue or remove this workspace link.`
      )
    }
    throw new RuntimeClientError(result.error.code, result.error.message)
  }
  if (result.issue.id !== link.issueId) {
    throw new RuntimeClientError(
      'miotsu_link_broken',
      `Miotsu returned issue ${result.issue.identifier} (id ${result.issue.id}) for the stored durable id ${link.issueId}. Link the issue again.`
    )
  }
  if (result.issue.identifier === link.identifier) {
    return {
      issueId: link.issueId,
      installationId: link.installationId,
      apiOrigin: link.apiOrigin,
      identifier: link.identifier
    }
  }

  const moved = movedLink(link, result.issue)
  const update = updateMiotsuWorkspaceLink(worktree, moved)
  await client.call('worktree.set', {
    worktree: `id:${worktree.id}`,
    ...update
  })
  return {
    issueId: link.issueId,
    installationId: link.installationId,
    apiOrigin: link.apiOrigin,
    identifier: moved.identifier,
    notice: `The linked Miotsu issue moved from ${link.identifier} to ${moved.identifier}; Kairo updated the workspace link and kept the durable issue id.`
  }
}

function movedLink(
  link: MiotsuWorkspaceLink,
  issue: Extract<MiotsuIssueGetResult, { ok: true }>['issue']
): MiotsuWorkspaceLink {
  return {
    ...link,
    identifier: issue.identifier,
    title: issue.title,
    projectId: issue.projectId,
    projectRef: issue.projectRef,
    webUrl: miotsuIssueWebUrl(issue.webUrl)
  }
}
