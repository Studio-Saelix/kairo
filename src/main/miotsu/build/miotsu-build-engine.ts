import type {
  MiotsuPushCancelFrame,
  MiotsuPushObjectiveFrame,
  MiotsuPushObjectiveFrameStatus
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
import { stopRunningBuilds as stopRunningBuildsForBuildEngine } from './miotsu-build-stop-running'
import { cancelJobFor, fenceCancelFor } from './miotsu-build-engine-cancel'
import { jobKey } from './miotsu-build-objective-values'

export type { MiotsuBuildConnection } from './miotsu-build-objective-types'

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
    this.ports.setAdvanceRouter?.(async (association) => {
      this.submitAdvance(
        {
          installationId: association.installationId,
          apiOrigin: association.apiOrigin,
          account: association.account
        },
        association.objectiveId,
        association.revision,
        association.runId
      )
    })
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
      // Fence now, outside the job tail: a cancel must not wait behind a blocked advance.
      await this.fenceCancel(connection, frame.objectiveId, frame.revision)
      this.runner.submit(key, { kind: 'cancel', connection, frame })
      return
    }
    await this.enqueueObjective(connection, deliveryId, {
      objectiveId: frame.objectiveId,
      revision: frame.revision,
      repository: frame.repository ?? null,
      target: frame.target ?? null,
      status: frame.status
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
      status?: MiotsuPushObjectiveFrameStatus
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
      status: objective.status ?? 'available',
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

  /** Turning receiving off stops every Run Kairo already started here, before it can write more. */
  stopRunningBuilds(connection: MiotsuBuildConnection, reason: string): Promise<void> {
    return stopRunningBuildsForBuildEngine(
      {
        store: this.store,
        ports: this.ports,
        put: (record) => this.put(connection, record)
      },
      connection,
      reason
    )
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
        status: event.frame.status,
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

  /** The immediately durable fence for a cancel, independent of the per-job queue. */
  private fenceCancel(
    connection: MiotsuBuildConnection,
    objectiveId: string,
    revision: number
  ): Promise<void> {
    return fenceCancelFor(this.transitionDeps(), connection, objectiveId, revision)
  }

  private cancel(
    connection: MiotsuBuildConnection,
    objectiveId: string,
    revision: number
  ): Promise<void> {
    return cancelJobFor(this.context(), connection, objectiveId, revision)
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
