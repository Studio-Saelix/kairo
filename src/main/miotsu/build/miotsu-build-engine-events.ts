import type {
  MiotsuPushObjectiveFrame,
  MiotsuPushObjectiveFrameStatus
} from '../../../shared/miotsu/miotsu-push-types'
import type { MiotsuBuildEnginePorts } from './miotsu-build-ports'
import type { MiotsuBuildRecord, MiotsuBuildStore } from './miotsu-build-store'
import { miotsuBuildConnectionKey } from './miotsu-build-store'
import type { MiotsuBuildConnection } from './miotsu-build-objective-types'
import { selectionOf } from './miotsu-build-objective-values'
import type { MiotsuJobEvent, MiotsuJobGuard } from './miotsu-job-runner'
import type { MiotsuJobMailboxStore } from './miotsu-job-mailbox-store'

function jobKey(connection: MiotsuBuildConnection, objectiveId: string): string {
  return `${miotsuBuildConnectionKey(connection)}\u0000${objectiveId}`
}

export type MiotsuBuildTransitionDeps = Readonly<{
  store: MiotsuBuildStore
  ports: MiotsuBuildEnginePorts
  put: (
    connection: MiotsuBuildConnection,
    record: Omit<MiotsuBuildRecord, 'connectionKey' | 'updatedAt'>
  ) => Promise<void>
}>

export type MiotsuBuildReplayDeps = MiotsuBuildTransitionDeps &
  Readonly<{
    mailbox: MiotsuJobMailboxStore
    runner: { submit: (key: string, event: MiotsuJobEvent) => void }
  }>

export async function replayJobs(
  deps: MiotsuBuildReplayDeps,
  connection: MiotsuBuildConnection,
  deliveryId: string
): Promise<void> {
  const key = miotsuBuildConnectionKey(connection)
  const records = await deps.store.recordsFor(key)
  const mailboxIds = await deps.mailbox.jobsFor(key)
  const submitted = new Set<string>()
  for (const objectiveId of mailboxIds) {
    const mailbox = await deps.mailbox.read(key, objectiveId)
    if (mailbox === null) {
      continue
    }
    if (
      mailbox.cancel !== undefined &&
      (mailbox.frame === undefined || mailbox.cancel.revision >= mailbox.frame.revision)
    ) {
      deps.runner.submit(jobKey(connection, objectiveId), {
        kind: 'cancel',
        connection,
        frame: {
          type: 'cancel',
          cursor: '',
          objectiveId,
          revision: mailbox.cancel.revision,
          cancelledAt: mailbox.cancel.cancelledAt
        }
      })
      submitted.add(objectiveId)
      continue
    }
    if (mailbox.frame !== undefined) {
      deps.runner.submit(jobKey(connection, objectiveId), {
        kind: 'revision',
        connection,
        objectiveId,
        revision: mailbox.frame.revision
      })
      deps.runner.submit(jobKey(connection, objectiveId), {
        kind: 'frame',
        connection,
        deliveryId: mailbox.frame.deliveryId || deliveryId,
        frame: syntheticFrame(
          objectiveId,
          mailbox.frame.revision,
          mailbox.frame.deliveryId || deliveryId,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mailbox stores the validated push status string.
          mailbox.frame.status as MiotsuPushObjectiveFrameStatus
        )
      })
      submitted.add(objectiveId)
    }
  }
  for (const record of records) {
    if (
      submitted.has(record.objectiveId) ||
      (record.stage !== 'blocked' &&
        record.stage !== 'waiting' &&
        record.stage !== 'workspace' &&
        record.stage !== 'claimed')
    ) {
      continue
    }
    deps.runner.submit(jobKey(connection, record.objectiveId), {
      kind: 'revision',
      connection,
      objectiveId: record.objectiveId,
      revision: record.revision
    })
    deps.runner.submit(jobKey(connection, record.objectiveId), {
      kind: 'frame',
      connection,
      deliveryId,
      frame: syntheticFrame(record.objectiveId, record.revision, deliveryId)
    })
  }
}

/** Stop the old Run, then own the branch for the newer revision before any admission read. */
export async function applyRevision(
  deps: MiotsuBuildTransitionDeps,
  event: Extract<MiotsuJobEvent, { kind: 'revision' }>
): Promise<void> {
  const record = await deps.store.get(miotsuBuildConnectionKey(event.connection), event.objectiveId)
  if (record === null || record.revision >= event.revision) {
    return
  }
  if (record.runId !== null) {
    const reason = `A newer objective revision ${event.revision} arrived; this Run stopped.`
    await deps.ports
      .fenceRun({
        selection: selectionOf(event.connection),
        objectiveId: event.objectiveId,
        runId: record.runId,
        reason
      })
      .catch(() => undefined)
    try {
      // Never hand the worktree to the newer revision while old workers can still write to it.
      await deps.ports.stopRun({
        selection: selectionOf(event.connection),
        objectiveId: event.objectiveId,
        runId: record.runId,
        reason
      })
    } catch (error) {
      await deps.put(event.connection, {
        objectiveId: event.objectiveId,
        revision: event.revision,
        stage: 'blocked',
        reason: `stopping: ${error instanceof Error ? error.message : String(error)}`,
        branch: record.branch,
        repoId: record.repoId,
        workspaceId: record.workspaceId,
        runId: record.runId,
        claimId: record.claimId
      })
      return
    }
  }
  await deps.put(event.connection, {
    objectiveId: event.objectiveId,
    revision: event.revision,
    stage: 'waiting',
    reason: null,
    branch: record.branch,
    repoId: record.repoId,
    workspaceId: record.workspaceId,
    runId: null,
    claimId: null
  })
}

export async function advanceExisting(
  deps: MiotsuBuildTransitionDeps,
  event: Extract<MiotsuJobEvent, { kind: 'advance' }>,
  guard: MiotsuJobGuard
): Promise<void> {
  if (!guard.isCurrent()) {
    return
  }
  const record = await deps.store.get(miotsuBuildConnectionKey(event.connection), event.objectiveId)
  if (record === null) {
    await deps.ports.advance({
      selection: selectionOf(event.connection),
      objectiveId: event.objectiveId,
      runId: event.runId
    })
    return
  }
  if (record.revision !== event.revision) {
    return
  }
  if (record.stage !== 'started' && record.stage !== 'blocked') {
    return
  }
  const advanced = await deps.ports.advance({
    selection: selectionOf(event.connection),
    objectiveId: event.objectiveId,
    runId: event.runId
  })
  if (!guard.isCurrent()) {
    return
  }
  if (!advanced.ok) {
    await deps.put(event.connection, {
      objectiveId: record.objectiveId,
      revision: record.revision,
      stage: 'blocked',
      reason: advanced.message,
      branch: record.branch,
      repoId: record.repoId,
      workspaceId: record.workspaceId,
      runId: record.runId,
      claimId: record.claimId
    })
    return
  }
  if (record.stage === 'blocked') {
    await deps.put(event.connection, {
      objectiveId: record.objectiveId,
      revision: record.revision,
      stage: 'started',
      reason: null,
      branch: record.branch,
      repoId: record.repoId,
      workspaceId: record.workspaceId,
      runId: record.runId,
      claimId: record.claimId
    })
  }
}

export function syntheticFrame(
  objectiveId: string,
  revision: number,
  deliveryId: string,
  status: MiotsuPushObjectiveFrameStatus = 'available'
): MiotsuPushObjectiveFrame {
  return {
    type: 'objective',
    cursor: '',
    deliveryId,
    objectiveId,
    revision,
    graphVersion: '',
    status
  }
}
