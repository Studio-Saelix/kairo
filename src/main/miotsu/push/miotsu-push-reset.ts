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
  /** A reconciled objective is still work the engine has not seen as a live frame. */
  onObjective?: (objective: MiotsuPushResetListPage['objectives'][number]) => Promise<void>
}>

export type MiotsuPushResetOutcome = Readonly<{
  /** The list pass returned ok and every page was read; the reset cursor may advance. */
  ok: boolean
  /** A known non-terminal objective was missing and its read also failed. */
  inconsistent: boolean
}>

const RESET_ATTEMPTS = 2

/**
 * One reset list pass, retried once. Every page must be read before anything is reconciled, and the
 * stream only advances the cursor when the pass is complete. 03-operations.md section 14.3.
 */
export async function runMiotsuPushReset(
  deps: MiotsuPushResetDeps,
  retentionSeconds: number
): Promise<MiotsuPushResetOutcome> {
  const updatedSince = new Date(deps.now() - retentionSeconds * 1000).toISOString()
  let outcome: MiotsuPushResetOutcome = { ok: false, inconsistent: false }
  for (let attempt = 0; attempt < RESET_ATTEMPTS; attempt += 1) {
    outcome = await resetPass(deps, updatedSince)
    if (outcome.ok && !outcome.inconsistent) {
      return outcome
    }
  }
  return outcome
}

async function resetPass(
  deps: MiotsuPushResetDeps,
  updatedSince: string
): Promise<MiotsuPushResetOutcome> {
  const listed = await deps.listReset({ deliveryId: deps.deliveryId, updatedSince })
  if (!listed.ok) {
    return { ok: false, inconsistent: false }
  }
  // A partial page set is not the full set; reconciling it would drop valid local state.
  if (listed.page.nextCursor !== null) {
    return { ok: false, inconsistent: false }
  }
  const listedIds = new Set<string>()
  for (const objective of listed.page.objectives) {
    listedIds.add(objective.objectiveId)
    await deps.store.putReceived(deps.connectionKey, recordOf(objective, deps.now()))
    await deps.onObjective?.(objective)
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
    await deps.onObjective?.(read.objective)
  }
  return { ok: true, inconsistent }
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
    ...(objective.deliveryId === undefined ? {} : { deliveryId: objective.deliveryId }),
    ...(objective.deliveryName === undefined ? {} : { deliveryName: objective.deliveryName }),
    target: objective.target,
    repository: objective.repository?.repositoryRef ?? null,
    baseBranch: objective.repository?.baseBranch ?? null,
    issueRefs: objective.repository?.issueIds ?? [],
    source: 'reset',
    receivedAt: new Date(now).toISOString(),
    cancelledAt: null
  }
}
