import type {
  MiotsuPushResetListPage,
  MiotsuPushResetListResult,
  MiotsuPushResetReadResult
} from '../../../shared/miotsu/miotsu-push-types'
import { isTerminalObjectiveStatus } from './miotsu-objective-ingress'
import type { MiotsuPushStore } from './miotsu-push-store'

export type MiotsuPushResetDeps = Readonly<{
  store: MiotsuPushStore
  connectionKey: string
  deliveryId: string
  listReset: (input: {
    deliveryId: string
    updatedSince: string
  }) => Promise<MiotsuPushResetListResult>
  readReset: (objectiveId: string) => Promise<MiotsuPushResetReadResult>
  now: () => number
}>

const RESET_ATTEMPTS = 2

/**
 * One reset list pass, retried once when a known non-terminal objective is missing and its read also
 * fails. The reset view keeps every non-terminal objective, so an omission is never terminal.
 */
export async function runMiotsuPushReset(
  deps: MiotsuPushResetDeps,
  retentionSeconds: number
): Promise<{ inconsistent: boolean }> {
  const updatedSince = new Date(deps.now() - retentionSeconds * 1000).toISOString()
  for (let attempt = 0; attempt < RESET_ATTEMPTS; attempt += 1) {
    if (!(await resetPass(deps, updatedSince))) {
      return { inconsistent: false }
    }
  }
  return { inconsistent: true }
}

/** Returns true when a known non-terminal objective was missing and its read also failed. */
async function resetPass(deps: MiotsuPushResetDeps, updatedSince: string): Promise<boolean> {
  const listed = await deps.listReset({ deliveryId: deps.deliveryId, updatedSince })
  if (!listed.ok) {
    return true
  }
  const listedIds = new Set<string>()
  for (const objective of listed.page.objectives) {
    listedIds.add(objective.objectiveId)
    await deps.store.putReceived(deps.connectionKey, recordOf(objective, deps.now()))
  }
  let inconsistent = false
  const known = await deps.store.receivedFor(deps.connectionKey)
  for (const objective of known) {
    if (listedIds.has(objective.objectiveId)) {
      continue
    }
    if (isTerminalObjectiveStatus(objective.status)) {
      await deps.store.dropReceived(deps.connectionKey, objective.objectiveId)
      continue
    }
    const read = await deps.readReset(objective.objectiveId)
    if (!read.ok) {
      inconsistent = true
      continue
    }
    await deps.store.putReceived(deps.connectionKey, recordOf(read.objective, deps.now()))
  }
  return inconsistent
}

function recordOf(
  objective: MiotsuPushResetListPage['objectives'][number],
  now: number
): Parameters<MiotsuPushStore['putReceived']>[1] {
  return {
    objectiveId: objective.objectiveId,
    revision: objective.revision,
    status: objective.status,
    graphVersion: objective.graphVersion,
    target: objective.target,
    repository: objective.repository?.repositoryRef ?? null,
    baseBranch: objective.repository?.baseBranch ?? null,
    issueRefs: objective.repository?.issueIds ?? [],
    source: 'reset',
    receivedAt: new Date(now).toISOString(),
    cancelledAt: null
  }
}
