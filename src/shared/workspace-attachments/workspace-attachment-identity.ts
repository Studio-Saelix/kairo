import type { WorkspaceAttachment } from '../worktree/types'

export function workspaceAttachmentIdentity(item: WorkspaceAttachment): string {
  const reference =
    item.provider === 'miotsu'
      ? [
          item.miotsuIssueId ?? item.identifier ?? item.number,
          item.miotsuInstallationId ?? '',
          item.miotsuApiOrigin ?? ''
        ]
      : item.provider === 'linear' || item.provider === 'jira'
        ? (item.identifier ?? item.linearIdentifier ?? item.jiraIdentifier ?? item.number)
        : item.number
  return JSON.stringify([item.provider, item.type, reference])
}
