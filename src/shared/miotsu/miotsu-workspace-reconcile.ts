import type { MiotsuCredentialError } from './miotsu-credential-types'
import type { MiotsuIssue, MiotsuIssueGetResult } from './miotsu-issue-types'
import type { MiotsuWorkspaceLink } from './miotsu-workspace-link'
import { miotsuIssueWebUrl } from '../new-workspace/workspace-source'

export type MiotsuLinkReconciliation =
  | Readonly<{
      status: 'resolved'
      link: MiotsuWorkspaceLink
      issue: MiotsuIssue
    }>
  | Readonly<{
      status: 'moved'
      link: MiotsuWorkspaceLink
      issue: MiotsuIssue
      previousIdentifier: string
      notice: string
    }>
  | Readonly<{
      status: 'broken'
      link: MiotsuWorkspaceLink
      message: string
      nextSteps: readonly string[]
      error?: MiotsuCredentialError
    }>
  | Readonly<{
      status: 'unavailable'
      link: MiotsuWorkspaceLink
      message: string
      nextSteps: readonly string[]
      error?: MiotsuCredentialError
    }>

/** Pure comparison of a stored link with a fresh read by durable id. */
export function reconcileMiotsuWorkspaceLink(
  link: MiotsuWorkspaceLink,
  result: MiotsuIssueGetResult
): MiotsuLinkReconciliation {
  if (!result.ok) {
    return {
      status: isGone(result.error) ? 'broken' : 'unavailable',
      link,
      message: isGone(result.error)
        ? `The linked Miotsu issue ${link.identifier} (id ${link.issueId}) no longer exists or is not visible to this connection.`
        : `Kairo could not re-read the linked Miotsu issue ${link.identifier}: ${result.error.message}`,
      nextSteps: isGone(result.error)
        ? ['Link a different Miotsu issue or remove this workspace link.']
        : ['Check the Miotsu connection, then retry.'],
      error: result.error
    }
  }
  if (result.issue.id !== link.issueId) {
    return {
      status: 'broken',
      link,
      message: `Miotsu returned issue ${result.issue.identifier} (id ${result.issue.id}) for the stored durable id ${link.issueId}.`,
      nextSteps: ['Link the issue again after confirming the Miotsu connection.']
    }
  }
  const updated = updatedLink(link, result.issue)
  if (result.issue.identifier === link.identifier) {
    return { status: 'resolved', link: updated, issue: result.issue }
  }
  return {
    status: 'moved',
    link: updated,
    issue: result.issue,
    previousIdentifier: link.identifier,
    notice: `The linked Miotsu issue moved from ${link.identifier} to ${result.issue.identifier}; Kairo kept the durable issue id and updated the workspace link.`
  }
}

export function updatedLink(link: MiotsuWorkspaceLink, issue: MiotsuIssue): MiotsuWorkspaceLink {
  return {
    ...link,
    identifier: issue.identifier,
    title: issue.title,
    projectId: issue.projectId,
    projectRef: issue.projectRef,
    webUrl: miotsuIssueWebUrl(issue.webUrl)
  }
}

function isGone(error: MiotsuCredentialError): boolean {
  return error.status === 404 || error.code === 'not_visible'
}
