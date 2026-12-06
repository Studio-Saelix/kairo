import type {
  MiotsuPushCancelFrame,
  MiotsuPushObjectiveFrame
} from '../../../shared/miotsu/miotsu-push-types'
import type { MiotsuBuildStatus } from '../../../shared/miotsu/miotsu-build-types'
import type { MiotsuBuildEnginePorts } from './miotsu-build-ports'
import type { MiotsuBuildRecord, MiotsuBuildStore } from './miotsu-build-store'
import { miotsuBuildConnectionKey } from './miotsu-build-store'
import { startObjectiveJob } from './miotsu-build-objective-job'
import { MiotsuJobRunner, type MiotsuJobEvent, type MiotsuJobGuard } from './miotsu-job-runner'
import {
  advanceExisting,
  applyRevision,
  replayJobs,
  type MiotsuBuildReplayDeps,
  type MiotsuBuildTransitionDeps
} from './miotsu-build-engine-events'
import type { MiotsuJobMailboxStore } from './miotsu-job-mailbox-store'
import type {
  MiotsuBuildConnection,
  MiotsuBuildEngineContext,
  PreviousBuildRecord
} from './miotsu-build-objective-types'
import { selectionOf } from './miotsu-build-objective-values'

export type { MiotsuBuildConnection } from './miotsu-build-objective-types'

function jobKey(connection: MiotsuBuildConnection, objectiveId: string): string {
  return `${miotsuBuildConnectionKey(connection)}\u0000${objectiveId}`
}

/**
 * One owner for every transition of a Miotsu job. Frames, cancels, newer revisions,
 * scheduler advances and resumes enter one mailbox per (connection, objective); a
 * newer revision is visible to an in-flight handler at its next checkpoint.
 */
export class MiotsuBuildEngine {
  private readonly runner: MiotsuJobRunner
  private replayTail: Promise<void> = Promise.resolve()

  constructor(
    private readonly store: MiotsuBuildStore,
    private readonly ports: MiotsuBuildEnginePorts,
    private readonly mailbox: MiotsuJobMailboxStore
  ) {
    this.runner = new MiotsuJobRunner((event, guard) => this.handle(event, guard))
  }

  async enqueueFrame(
    connection: MiotsuBuildConnection,
    deliveryId: string,
    frame: MiotsuPushObjectiveFrame | MiotsuPushCancelFrame
  ): Promise<void> {
    const connectionKey = miotsuBuildConnectionKey(connection)
    const key = jobKey(connection, frame.objectiveId)
    if (frame.type === 'cancel') {
      await this.mailbox.recordCancel(connectionKey, frame.objectiveId, {
        revision: frame.revision,
        cancelledAt: frame.cancelledAt
      })
      this.runner.submit(key, { kind: 'cancel', connection, frame })
      return
    }
    await this.enqueueObjective(connection, deliveryId, {
      objectiveId: frame.objectiveId,
      revision: frame.revision,
      repository: frame.repository ?? null,
      target: frame.target ?? null
    })
  }

  /** Reset replay and reconnect pass the same work as a live objective frame. */
  async enqueueObjective(
    connection: MiotsuBuildConnection,
    deliveryId: string,
    objective: {
      objectiveId: string
      revision: number
      repository: string | null
      target: string | null
    }
  ): Promise<void> {
    const connectionKey = miotsuBuildConnectionKey(connection)
    const key = jobKey(connection, objective.objectiveId)
    const frame: MiotsuPushObjectiveFrame = {
      type: 'objective',
      cursor: '',
      deliveryId,
      objectiveId: objective.objectiveId,
      revision: objective.revision,
      graphVersion: '',
      status: 'available',
      ...(objective.repository === null ? {} : { repository: objective.repository }),
      ...(objective.target === null ? {} : { target: objective.target })
    }
    await this.mailbox.recordFrame(connectionKey, objective.objectiveId, {
      revision: objective.revision,
      status: frame.status,
      repository: objective.repository,
      target: objective.target,
      deliveryId
    })
    this.runner.submit(key, {
      kind: 'revision',
      connection,
      objectiveId: objective.objectiveId,
      revision: objective.revision
    })
    this.runner.submit(key, { kind: 'frame', connection, deliveryId, frame })
  }

  /** Reconnect or a settings change retries records and mailbox events left by a crash. */
  resume(connection: MiotsuBuildConnection, deliveryId: string): void {
    this.replayTail = this.replayTail
      .then(() => replayJobs(this.replayDeps(), connection, deliveryId))
      .catch(() => undefined)
  }

  /** The scheduler's advance enters the same mailbox as a frame or cancel. */
  submitAdvance(
    connection: MiotsuBuildConnection,
    objectiveId: string,
    revision: number,
    runId: string
  ): void {
    this.runner.submit(jobKey(connection, objectiveId), {
      kind: 'advance',
      connection,
      objectiveId,
      revision,
      runId
    })
  }

  async whenIdle(): Promise<void> {
    for (;;) {
      const replay = this.replayTail
      await replay
      await this.runner.whenIdle()
      if (replay === this.replayTail) {
        return
      }
    }
  }

  latestRevision(connection: MiotsuBuildConnection, objectiveId: string): number {
    return this.runner.currentRevision(jobKey(connection, objectiveId))
  }

  statuses(connection: MiotsuBuildConnection): Promise<readonly MiotsuBuildStatus[]> {
    return this.store.statuses(miotsuBuildConnectionKey(connection))
  }

  private async handle(event: MiotsuJobEvent, guard: MiotsuJobGuard): Promise<void> {
    if (event.kind === 'revision') {
      await applyRevision(this.transitionDeps(), event)
      return
    }
    if (event.kind === 'advance') {
      await advanceExisting(this.transitionDeps(), event, guard)
      return
    }
    if (event.kind === 'cancel') {
      await this.cancel(event.connection, event.frame.objectiveId, event.frame.revision)
      await this.mailbox.clearCancel(
        miotsuBuildConnectionKey(event.connection),
        event.frame.objectiveId,
        event.frame.revision
      )
      return
    }
    await startObjectiveJob(
      this.context(),
      {
        kind: 'objective',
        connection: event.connection,
        deliveryId: event.deliveryId,
        objectiveId: event.frame.objectiveId,
        revision: event.frame.revision,
        repository: event.frame.repository ?? null,
        target: event.frame.target ?? null,
        resume: true
      },
      guard
    )
    const record = await this.store.get(
      miotsuBuildConnectionKey(event.connection),
      event.frame.objectiveId
    )
    if (
      record !== null &&
      record.revision >= event.frame.revision &&
      record.stage !== 'waiting' &&
      record.stage !== 'workspace' &&
      record.stage !== 'claimed'
    ) {
      await this.mailbox.clearFrame(
        miotsuBuildConnectionKey(event.connection),
        event.frame.objectiveId,
        event.frame.revision
      )
    }
  }

  private transitionDeps(): MiotsuBuildTransitionDeps {
    return {
      store: this.store,
      ports: this.ports,
      put: (connection, record) => this.put(connection, record)
    }
  }

  private replayDeps(): MiotsuBuildReplayDeps {
    return { ...this.transitionDeps(), mailbox: this.mailbox, runner: this.runner }
  }

  private context(): MiotsuBuildEngineContext {
    return {
      store: this.store,
      ports: this.ports,
      put: (connection, record) => this.put(connection, record),
      block: (connection, objectiveId, revision, reason, previous) =>
        this.block(connection, objectiveId, revision, reason, previous),
      finish: (connection, objectiveId, revision, previous) =>
        this.finish(connection, objectiveId, revision, previous)
    }
  }

  private async cancel(
    connection: MiotsuBuildConnection,
    objectiveId: string,
    revision: number
  ): Promise<void> {
    const record = await this.store.get(miotsuBuildConnectionKey(connection), objectiveId)
    if (record?.stage === 'cancelled' || (record !== null && record.revision !== revision)) {
      return
    }
    const selection = selectionOf(connection)
    const run =
      record?.runId !== null && record?.runId !== undefined
        ? { runId: record.runId, branch: record.branch ?? '' }
        : await this.ports.findRun(selection, objectiveId, revision)
    if (run !== null && run.runId.length > 0) {
      await this.ports
        .stopRun({
          selection,
          objectiveId,
          runId: run.runId,
          reason: 'Miotsu cancelled this objective.'
        })
        .catch(() => undefined)
    }
    await this.put(connection, {
      objectiveId,
      revision: record?.revision ?? revision,
      stage: 'cancelled',
      reason: null,
      branch: record?.branch ?? null,
      repoId: record?.repoId ?? null,
      workspaceId: record?.workspaceId ?? null,
      runId: record?.runId ?? null,
      claimId: record?.claimId ?? null
    })
  }

  private async block(
    connection: MiotsuBuildConnection,
    objectiveId: string,
    revision: number,
    reason: string,
    previous: PreviousBuildRecord
  ): Promise<void> {
    await this.put(connection, {
      objectiveId,
      revision,
      stage: 'blocked',
      reason,
      branch: previous?.branch ?? null,
      repoId: previous?.repoId ?? null,
      workspaceId: previous?.workspaceId ?? null,
      runId: previous?.runId ?? null,
      claimId: previous?.claimId ?? null
    })
  }

  private async finish(
    connection: MiotsuBuildConnection,
    objectiveId: string,
    revision: number,
    previous: PreviousBuildRecord
  ): Promise<void> {
    await this.put(connection, {
      objectiveId,
      revision,
      stage: 'done',
      reason: null,
      branch: previous?.branch ?? null,
      repoId: previous?.repoId ?? null,
      workspaceId: previous?.workspaceId ?? null,
      runId: previous?.runId ?? null,
      claimId: previous?.claimId ?? null
    })
  }

  private async put(
    connection: MiotsuBuildConnection,
    record: Omit<MiotsuBuildRecord, 'connectionKey' | 'updatedAt'>
  ): Promise<void> {
    const connectionKey = miotsuBuildConnectionKey(connection)
    if (this.runner.currentRevision(jobKey(connection, record.objectiveId)) > record.revision) {
      return
    }
    const written = await this.store.putIfCurrent({
      ...record,
      connectionKey: connectionKey,
      updatedAt: this.ports.now()
    })
    if (written) {
      this.ports.onChanged()
    }
  }
}
