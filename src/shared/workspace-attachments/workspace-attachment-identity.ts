import type { WorkspaceAttachment } from '../worktree/types'

export function workspaceAttachmentIdentity(item: WorkspaceAttachment): string {
  return JSON.stringify([
    item.provider,
    item.type,
    item.provider === 'linear' || item.provider === 'jira' || item.provider === 'miotsu'
      ? (item.identifier ??
        item.linearIdentifier ??
        item.jiraIdentifier ??
        item.miotsuIdentifier ??
        item.number)
      : item.number
  ])
}
