import type { MiotsuBuildRecord, MiotsuBuildStore } from './miotsu-build-store'
import { miotsuBuildConnectionKey } from './miotsu-build-store'
import type { MiotsuBuildEnginePorts } from './miotsu-build-ports'
import type { MiotsuBuildConnection } from './miotsu-build-objective-types'
import { selectionOf } from './miotsu-build-objective-values'

type TransitionDeps = Readonly<{
  store: MiotsuBuildStore
  ports: MiotsuBuildEnginePorts
  put: (
    connection: MiotsuBuildConnection,
    record: Omit<MiotsuBuildRecord, 'connectionKey' | 'updatedAt'>
  ) => Promise<void>
}>

/** The immediately durable fence for a cancel, independent of the per-job queue. */
export async function fenceCancelFor(
  deps: Pick<TransitionDeps, 'store' | 'ports'>,
  connection: MiotsuBuildConnection,
  objectiveId: string,
  revision: number
): Promise<void> {
  const record = await deps.store.get(miotsuBuildConnectionKey(connection), objectiveId)
  // Only a strictly older cancel is history; a newer one applies to the live revision.
  if (record !== null && record.revision > revision) {
    return
  }
  const selection = selectionOf(connection)
  const runId =
    record?.runId ?? (await deps.ports.findRun(selection, objectiveId, revision))?.runId ?? null
  if (runId === null) {
    return
  }
  await deps.ports
    .fenceRun({
      selection,
      objectiveId,
      runId,
      reason: 'Miotsu cancelled this objective.'
    })
    .catch(() => undefined)
}

/** Reconcile a cancel against the held or a newer revision, then stop the Run and mark it. */
export async function cancelJobFor(
  deps: TransitionDeps,
  connection: MiotsuBuildConnection,
  objectiveId: string,
  revision: number
): Promise<void> {
  const record = await deps.store.get(miotsuBuildConnectionKey(connection), objectiveId)
  if (record?.stage === 'cancelled' || (record !== null && record.revision > revision)) {
    return
  }
  const selection = selectionOf(connection)
  const run =
    record?.runId !== null && record?.runId !== undefined
      ? { runId: record.runId, branch: record.branch ?? '' }
      : await deps.ports.findRun(selection, objectiveId, revision)
  if (run !== null && run.runId.length > 0) {
    await deps.ports
      .fenceRun({
        selection,
        objectiveId,
        runId: run.runId,
        reason: 'Miotsu cancelled this objective.'
      })
      .catch(() => undefined)
    await deps.ports
      .stopRun({
        selection,
        objectiveId,
        runId: run.runId,
        reason: 'Miotsu cancelled this objective.'
      })
      .catch(() => undefined)
  }
  await deps.put(connection, {
    objectiveId,
    revision: Math.max(record?.revision ?? revision, revision),
    stage: 'cancelled',
    reason: null,
    branch: record?.branch ?? null,
    repoId: record?.repoId ?? null,
    workspaceId: record?.workspaceId ?? null,
    runId: record?.runId ?? null,
    claimId: record?.claimId ?? null
  })
}
