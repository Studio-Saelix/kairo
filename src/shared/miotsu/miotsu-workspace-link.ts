import type { TaskSourceContext } from '../work-items/task-source-context'
import { normalizeTaskSourceContext } from '../work-items/task-source-context'
import type { MiotsuConnectionIdentity, MiotsuIssue } from './miotsu-issue-types'
import type { WorkspaceAttachment, WorkspaceLinkedItem } from '../worktree/types'
import { getWorkspaceAttachments } from '../workspace-attachments/workspace-attachments'
import type { WorkspaceAttachmentMetadata } from '../workspace-attachments/workspace-attachment-legacy'
import { normalizeWorkspaceAttachment } from '../workspace-attachments/workspace-attachment-normalization'
import { normalizeWorkspaceLinkedItem } from '../workspace-attachments/workspace-linked-item'
import { miotsuIssueWebUrl } from '../new-workspace/workspace-source'

/** The durable association a workspace keeps after creation; display forms may change. REQ-102. */
export type MiotsuWorkspaceLink = Readonly<{
  issueId: string
  installationId: string
  apiOrigin: string
  projectId: string
  projectRef: string | null
  identifier: string
  title: string
  webUrl: string | null
  taskSourceContext: TaskSourceContext
}>

export type MiotsuWorkspaceAssociation = Readonly<{
  linkedItems: WorkspaceAttachment[]
  linkedWorkItem: WorkspaceLinkedItem | null
  linkedTaskSourceContext: TaskSourceContext
}>

export type BuildMiotsuWorkspaceAssociationArgs = Readonly<{
  issue: Pick<
    MiotsuIssue,
    'id' | 'title' | 'identifier' | 'projectId' | 'projectRef' | 'projectKey' | 'webUrl'
  >
  connection: MiotsuConnectionIdentity
  hostId?: string | null
  repoId?: string | null
}>

/** Builds the same attachment and source-context shape Linear and Jira links already use. */
export function buildMiotsuWorkspaceAssociation(
  args: BuildMiotsuWorkspaceAssociationArgs
): MiotsuWorkspaceAssociation {
  const { issue, connection } = args
  const webUrl = miotsuIssueWebUrl(issue.webUrl)
  const context = normalizeTaskSourceContext({
    provider: 'miotsu',
    projectId: issue.projectId,
    hostId: args.hostId,
    repoId: args.repoId,
    providerIdentity: {
      provider: 'miotsu',
      installationId: connection.installationId,
      apiOrigin: connection.apiOrigin,
      issueId: issue.id,
      projectId: issue.projectId
    }
  })
  if (!context) {
    throw new Error('A Miotsu workspace link needs a durable issue, installation and API origin.')
  }
  const attachment = normalizeWorkspaceAttachment({
    provider: 'miotsu',
    type: 'issue',
    number: 0,
    identifier: issue.identifier,
    title: issue.title,
    ...(webUrl ? { url: webUrl } : {}),
    miotsuIssueId: issue.id,
    miotsuInstallationId: connection.installationId,
    miotsuApiOrigin: connection.apiOrigin,
    miotsuProjectId: issue.projectId,
    ...(issue.projectRef ? { miotsuProjectRef: issue.projectRef } : {}),
    miotsuIdentifier: issue.identifier,
    taskSourceContext: context
  })
  if (!attachment) {
    throw new Error('Kairo could not build a valid Miotsu workspace link.')
  }
  return {
    linkedItems: [attachment],
    linkedWorkItem: normalizeWorkspaceLinkedItem(attachment),
    linkedTaskSourceContext: context
  }
}

/** Reads the association from stored workspace metadata, deriving the durable parts. */
export function readMiotsuWorkspaceLink(
  meta: WorkspaceAttachmentMetadata | null | undefined
): MiotsuWorkspaceLink | null {
  if (!meta) {
    return null
  }
  const attachment = getWorkspaceAttachments(meta).find(
    (item) => item.provider === 'miotsu' && item.type === 'issue'
  )
  if (!attachment) {
    return null
  }
  const identity = attachment.taskSourceContext?.providerIdentity
  const issueId = attachment.miotsuIssueId
  const installationId = attachment.miotsuInstallationId
  const apiOrigin = attachment.miotsuApiOrigin
  const projectId = attachment.miotsuProjectId ?? attachment.taskSourceContext?.projectId
  const identifier =
    attachment.miotsuIdentifier ?? attachment.identifier ?? attachment.title?.trim() ?? ''
  if (
    !issueId ||
    !installationId ||
    !apiOrigin ||
    !projectId ||
    !identifier ||
    !attachment.taskSourceContext ||
    identity?.provider !== 'miotsu' ||
    identity.issueId !== issueId ||
    identity.installationId !== installationId ||
    identity.apiOrigin !== apiOrigin
  ) {
    return null
  }
  return {
    issueId,
    installationId,
    apiOrigin,
    projectId,
    projectRef: attachment.miotsuProjectRef ?? null,
    identifier,
    title: attachment.title?.trim() ?? identifier,
    webUrl: miotsuIssueWebUrl(attachment.url ?? null),
    taskSourceContext: attachment.taskSourceContext
  }
}

/** Persists a moved issue's new display forms without changing its durable identity. */
export function updateMiotsuWorkspaceLink(
  meta: WorkspaceAttachmentMetadata,
  link: MiotsuWorkspaceLink
): Pick<WorkspaceAttachmentMetadata, 'linkedItems' | 'linkedWorkItem' | 'linkedTaskSourceContext'> {
  const items = getWorkspaceAttachments(meta).map((item) =>
    item.provider === 'miotsu' && item.type === 'issue'
      ? {
          ...item,
          identifier: link.identifier,
          title: link.title,
          ...(link.webUrl ? { url: link.webUrl } : { url: undefined }),
          ...(link.projectRef ? { miotsuProjectRef: link.projectRef } : {}),
          miotsuIdentifier: link.identifier
        }
      : item
  )
  const taskSourceContext: TaskSourceContext = {
    ...link.taskSourceContext,
    projectId: link.projectId,
    providerIdentity:
      link.taskSourceContext.providerIdentity?.provider === 'miotsu'
        ? { ...link.taskSourceContext.providerIdentity, projectId: link.projectId }
        : link.taskSourceContext.providerIdentity
  }
  return {
    linkedItems: items,
    linkedWorkItem: normalizeWorkspaceLinkedItem(
      items.find((item) => item.provider === 'miotsu' && item.type === 'issue')
    ),
    linkedTaskSourceContext: taskSourceContext
  }
}

export function miotsuLinkIdentity(link: MiotsuWorkspaceLink): string {
  return JSON.stringify([link.installationId, link.apiOrigin, link.issueId])
}
