import type { MiotsuCredentialError } from '../../../../shared/miotsu/miotsu-credential-types'
import type {
  MiotsuIssue,
  MiotsuIssueGetResult
} from '../../../../shared/miotsu/miotsu-issue-types'
import type { WorkspaceAttachmentMetadata } from '../../../../shared/workspace-attachments/workspace-attachment-legacy'
import {
  readMiotsuWorkspaceLink,
  updateMiotsuWorkspaceLink,
  type MiotsuWorkspaceLink
} from '../../../../shared/miotsu/miotsu-workspace-link'
import { miotsuIssueWebUrl } from '../../../../shared/new-workspace/workspace-source'
import { getMiotsuIssueService } from '../miotsu-issue-service'

export type MiotsuIssueFetcher = (args: {
  installationId: string
  apiOrigin: string
  issueId: string
}) => Promise<MiotsuIssueGetResult>

export type MiotsuCurrentIssueResolution =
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
  | Readonly<{
      status: 'not_linked'
      message: string
      nextSteps: readonly string[]
    }>

/**
 * Re-reads the linked issue by its stored durable id after a restart. A changed identifier with the
 * same id is a move: the stored display form is updated and reported once. A missing id breaks the
 * link instead of falling back to a stale identifier. REQ-101, REQ-102.
 */
export async function resolveMiotsuCurrentIssue(
  link: MiotsuWorkspaceLink,
  fetchIssue: MiotsuIssueFetcher
): Promise<MiotsuCurrentIssueResolution> {
  const result = await fetchIssue({
    installationId: link.installationId,
    apiOrigin: link.apiOrigin,
    issueId: link.issueId
  })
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
  const updated = movedLink(link, result.issue)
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

export async function resolveMiotsuCurrentIssueFromMeta(
  meta: WorkspaceAttachmentMetadata | null | undefined,
  fetchIssue: MiotsuIssueFetcher = fetchStoredMiotsuIssue
): Promise<MiotsuCurrentIssueResolution> {
  const link = readMiotsuWorkspaceLink(meta)
  if (!link) {
    return {
      status: 'not_linked',
      message: 'The current workspace is not linked to a Miotsu issue.',
      nextSteps: ['Open a Miotsu-linked workspace or pass an explicit issue id.']
    }
  }
  return resolveMiotsuCurrentIssue(link, fetchIssue)
}

/** Persists a moved identifier so later resolutions stay quiet. */
export function applyMiotsuCurrentIssueResolution(
  meta: WorkspaceAttachmentMetadata,
  resolution: MiotsuCurrentIssueResolution
): ReturnType<typeof updateMiotsuWorkspaceLink> | null {
  return resolution.status === 'moved' ? updateMiotsuWorkspaceLink(meta, resolution.link) : null
}

async function fetchStoredMiotsuIssue(args: {
  installationId: string
  apiOrigin: string
  issueId: string
}): Promise<MiotsuIssueGetResult> {
  return getMiotsuIssueService().getIssue({
    issue: args.issueId,
    installationId: args.installationId,
    apiOrigin: args.apiOrigin
  })
}

function movedLink(link: MiotsuWorkspaceLink, issue: MiotsuIssue): MiotsuWorkspaceLink {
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
