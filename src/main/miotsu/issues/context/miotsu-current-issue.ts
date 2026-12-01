import type { MiotsuIssueGetResult } from '../../../../shared/miotsu/miotsu-issue-types'
import type { WorkspaceAttachmentMetadata } from '../../../../shared/workspace-attachments/workspace-attachment-legacy'
import {
  readMiotsuWorkspaceLink,
  updateMiotsuWorkspaceLink,
  type MiotsuWorkspaceLink
} from '../../../../shared/miotsu/miotsu-workspace-link'
import {
  reconcileMiotsuWorkspaceLink,
  type MiotsuLinkReconciliation
} from '../../../../shared/miotsu/miotsu-workspace-reconcile'
import { getMiotsuIssueService } from '../miotsu-issue-service'

export type MiotsuIssueFetcher = (args: {
  installationId: string
  apiOrigin: string
  issueId: string
}) => Promise<MiotsuIssueGetResult>

export type MiotsuCurrentIssueResolution =
  | MiotsuLinkReconciliation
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
  return reconcileMiotsuWorkspaceLink(link, result)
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
