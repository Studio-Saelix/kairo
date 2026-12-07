import type { MiotsuObjectiveRecord } from '../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuBuildSelection } from './miotsu-build-ports'
import {
  getLinkedWorkItemWorkspaceName,
  slugifyForWorkspaceName
} from '../../../shared/workspace/naming/workspace-name'
import type { MiotsuBuildConnection } from './miotsu-build-objective-types'
import { miotsuBuildConnectionKey } from './miotsu-build-store'

/** One mailbox per connection and objective, shared by every transition of that job. */
export function jobKey(connection: MiotsuBuildConnection, objectiveId: string): string {
  return `${miotsuBuildConnectionKey(connection)}\u0000${objectiveId}`
}

export function selectionOf(connection: MiotsuBuildConnection): MiotsuBuildSelection {
  return {
    installationId: connection.installationId,
    apiOrigin: connection.apiOrigin,
    account: connection.account
  }
}

export function normalizeRepository(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.git$/i, '')
}

export function workspaceNames(
  objective: MiotsuObjectiveRecord,
  issueId: number | undefined
): { seed: string; displayName: string } {
  const node =
    issueId === undefined
      ? undefined
      : objective.document.nodes.find((entry) => entry.issueId === issueId)
  const target =
    issueId === undefined
      ? undefined
      : objective.document.targets.find((entry) => entry.issueId === issueId)
  const identifier = node?.identifier ?? target?.identifier ?? `issue-${issueId ?? 0}`
  const seed = slugifyForWorkspaceName(identifier) || `issue-${issueId ?? 0}`
  const named = getLinkedWorkItemWorkspaceName({
    type: 'issue',
    number: 0,
    title: node?.title ?? objective.desiredOutcome,
    provider: 'miotsu',
    miotsuIdentifier: identifier
  })
  return {
    seed,
    displayName: named?.displayName ?? identifier
  }
}
