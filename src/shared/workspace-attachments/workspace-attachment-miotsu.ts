import { parseOrigin } from '../saelix-connect/discovery-url'
import type { TaskSourceContext } from '../work-items/task-source-context'
import type { WorkspaceAttachment } from '../worktree/types'

/** Durable Miotsu fields that may enter workspace metadata; a token or header never does. */
export type MiotsuAttachmentFields = Pick<
  WorkspaceAttachment,
  | 'miotsuIssueId'
  | 'miotsuInstallationId'
  | 'miotsuApiOrigin'
  | 'miotsuProjectId'
  | 'miotsuProjectRef'
  | 'miotsuIdentifier'
>

export function normalizeMiotsuAttachmentFields(
  raw: Record<string, unknown>
): MiotsuAttachmentFields | null {
  const issueId = nonEmpty(raw.miotsuIssueId)
  const installationId = nonEmpty(raw.miotsuInstallationId)
  const rawOrigin = nonEmpty(raw.miotsuApiOrigin)
  const apiOrigin = rawOrigin === undefined ? null : parseOrigin(rawOrigin)
  if (!issueId || !installationId || !apiOrigin) {
    return null
  }
  return {
    miotsuIssueId: issueId,
    miotsuInstallationId: installationId,
    miotsuApiOrigin: apiOrigin,
    ...(nonEmpty(raw.miotsuProjectId) ? { miotsuProjectId: nonEmpty(raw.miotsuProjectId) } : {}),
    ...(nonEmpty(raw.miotsuProjectRef) ? { miotsuProjectRef: nonEmpty(raw.miotsuProjectRef) } : {}),
    ...(nonEmpty(raw.miotsuIdentifier) ? { miotsuIdentifier: nonEmpty(raw.miotsuIdentifier) } : {})
  }
}

export function isMiotsuAttachmentSourceContextMatch(
  item: WorkspaceAttachment,
  context: TaskSourceContext
): boolean {
  const identity = context.providerIdentity
  return (
    identity?.provider === 'miotsu' &&
    identity.issueId === item.miotsuIssueId &&
    identity.installationId === item.miotsuInstallationId &&
    identity.apiOrigin === item.miotsuApiOrigin
  )
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}
