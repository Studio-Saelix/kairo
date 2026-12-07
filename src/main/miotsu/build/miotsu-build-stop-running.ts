import type { MiotsuBuildEnginePorts } from './miotsu-build-ports'
import type { MiotsuBuildConnection } from './miotsu-build-objective-types'
import { selectionOf } from './miotsu-build-objective-values'
import {
  miotsuBuildConnectionKey,
  type MiotsuBuildRecord,
  type MiotsuBuildStore
} from './miotsu-build-store'

type StopRunningDeps = Readonly<{
  store: MiotsuBuildStore
  ports: MiotsuBuildEnginePorts
  put: (record: Omit<MiotsuBuildRecord, 'connectionKey' | 'updatedAt'>) => Promise<void>
}>

/** Turning receiving off stops every Run Kairo already started here, before it can write more. */
export async function stopRunningBuilds(
  deps: StopRunningDeps,
  connection: MiotsuBuildConnection,
  reason: string
): Promise<void> {
  for (const record of await deps.store.recordsFor(miotsuBuildConnectionKey(connection))) {
    if (
      record.runId === null ||
      record.stage === 'done' ||
      record.stage === 'cancelled' ||
      record.stage === 'blocked'
    ) {
      continue
    }
    await deps.put({
      objectiveId: record.objectiveId,
      revision: record.revision,
      stage: 'stopping',
      reason: `stopping: ${reason}`,
      branch: record.branch,
      repoId: record.repoId,
      workspaceId: record.workspaceId,
      runId: record.runId,
      claimId: record.claimId
    })
    try {
      await deps.ports.stopRun({
        selection: selectionOf(connection),
        objectiveId: record.objectiveId,
        runId: record.runId,
        reason
      })
    } catch {
      // The stopping row stays visible and a later reconnect retries the same stop.
      continue
    }
    await deps.put({
      objectiveId: record.objectiveId,
      revision: record.revision,
      stage: 'blocked',
      reason: `${reason} The Run was stopped, so Miotsu can offer it again when receiving is on.`,
      branch: record.branch,
      repoId: record.repoId,
      workspaceId: record.workspaceId,
      runId: record.runId,
      claimId: record.claimId
    })
  }
}
