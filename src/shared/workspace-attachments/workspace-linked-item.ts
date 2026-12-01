import type { WorkspaceLinkedItem } from '../worktree/types'

export function areWorkspaceLinkedItemsEqual(
  a: WorkspaceLinkedItem | null | undefined,
  b: WorkspaceLinkedItem | null | undefined
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b) {
    return !a && !b
  }
  return (
    a.provider === b.provider &&
    a.type === b.type &&
    a.number === b.number &&
    a.title === b.title &&
    a.url === b.url &&
    (a.linearIdentifier ?? null) === (b.linearIdentifier ?? null) &&
    (a.jiraIdentifier ?? null) === (b.jiraIdentifier ?? null) &&
    (a.miotsuIdentifier ?? null) === (b.miotsuIdentifier ?? null) &&
    (a.miotsuIssueId ?? null) === (b.miotsuIssueId ?? null) &&
    (a.miotsuInstallationId ?? null) === (b.miotsuInstallationId ?? null) &&
    (a.miotsuApiOrigin ?? null) === (b.miotsuApiOrigin ?? null) &&
    (a.miotsuProjectId ?? null) === (b.miotsuProjectId ?? null) &&
    (a.miotsuProjectRef ?? null) === (b.miotsuProjectRef ?? null) &&
    (a.repoId ?? null) === (b.repoId ?? null)
  )
}

export function normalizeWorkspaceLinkedItem(value: unknown): WorkspaceLinkedItem | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const raw = value as Partial<WorkspaceLinkedItem>
  if (
    raw.provider !== 'github' &&
    raw.provider !== 'gitlab' &&
    raw.provider !== 'linear' &&
    raw.provider !== 'jira' &&
    raw.provider !== 'miotsu'
  ) {
    return null
  }
  if (raw.type !== 'issue' && raw.type !== 'pr' && raw.type !== 'mr') {
    return null
  }
  if (raw.provider === 'miotsu') {
    if (
      raw.type !== 'issue' ||
      raw.number !== 0 ||
      typeof raw.miotsuIssueId !== 'string' ||
      raw.miotsuIssueId.trim().length === 0 ||
      typeof raw.miotsuInstallationId !== 'string' ||
      raw.miotsuInstallationId.trim().length === 0 ||
      typeof raw.miotsuApiOrigin !== 'string' ||
      raw.miotsuApiOrigin.trim().length === 0
    ) {
      return null
    }
  }
  if (
    typeof raw.number !== 'number' ||
    !Number.isFinite(raw.number) ||
    typeof raw.title !== 'string' ||
    raw.title.trim().length === 0 ||
    typeof raw.url !== 'string' ||
    raw.url.trim().length === 0
  ) {
    return null
  }
  return {
    provider: raw.provider,
    type: raw.type,
    number: raw.number,
    title: raw.title.trim(),
    url: raw.url.trim(),
    ...(typeof raw.linearIdentifier === 'string' && raw.linearIdentifier.trim().length > 0
      ? { linearIdentifier: raw.linearIdentifier.trim() }
      : {}),
    ...(typeof raw.jiraIdentifier === 'string' && raw.jiraIdentifier.trim().length > 0
      ? { jiraIdentifier: raw.jiraIdentifier.trim() }
      : {}),
    ...(typeof raw.miotsuIdentifier === 'string' && raw.miotsuIdentifier.trim().length > 0
      ? { miotsuIdentifier: raw.miotsuIdentifier.trim() }
      : {}),
    ...(raw.provider === 'miotsu'
      ? {
          miotsuIssueId: raw.miotsuIssueId!.trim(),
          miotsuInstallationId: raw.miotsuInstallationId!.trim(),
          miotsuApiOrigin: raw.miotsuApiOrigin!.trim(),
          ...(typeof raw.miotsuProjectId === 'string' && raw.miotsuProjectId.trim().length > 0
            ? { miotsuProjectId: raw.miotsuProjectId.trim() }
            : {}),
          ...(typeof raw.miotsuProjectRef === 'string' && raw.miotsuProjectRef.trim().length > 0
            ? { miotsuProjectRef: raw.miotsuProjectRef.trim() }
            : {})
        }
      : {}),
    ...(typeof raw.repoId === 'string' && raw.repoId.trim().length > 0
      ? { repoId: raw.repoId.trim() }
      : {})
  }
}
