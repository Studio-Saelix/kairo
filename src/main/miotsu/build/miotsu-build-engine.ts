import type {
  MiotsuPushCancelFrame,
  MiotsuPushObjectiveFrame
} from '../../../shared/miotsu/miotsu-push-types'
import type { MiotsuBuildStatus } from '../../../shared/miotsu/miotsu-build-types'
import type { MiotsuBuildEnginePorts } from './miotsu-build-ports'
import type { MiotsuBuildRecord, MiotsuBuildStore } from './miotsu-build-store'
import { miotsuBuildConnectionKey } from './miotsu-build-store'
import { startObjectiveJob } from './miotsu-build-objective-job'
import type {
  MiotsuBuildConnection,
  MiotsuBuildEngineContext,
  ObjectiveJob,
  PreviousBuildRecord
} from './miotsu-build-objective-types'
import { selectionOf } from './miotsu-build-objective-values'

export type { MiotsuBuildConnection } from './miotsu-build-objective-types'

type CancelJob = Readonly<{
  kind: 'cancel'
  connection: MiotsuBuildConnection
  objectiveId: string
  revision: number
}>

type BuildJob = ObjectiveJob | CancelJob

/**
 * Turns an objective frame addressed to this computer into a worktree, a claim and a started Run.
 * It admits and maps before claiming, releases instead of failing on a pre-start error, and never
 * creates a second workspace or Run for an objective, revision and execution reference. K4.
 */
export class MiotsuBuildEngine {
  private tail: Promise<void> = Promise.resolve()
  private readonly queued = new Set<string>()

  constructor(
    private readonly store: MiotsuBuildStore,
    private readonly ports: MiotsuBuildEnginePorts
  ) {}

  async enqueueFrame(
    connection: MiotsuBuildConnection,
    deliveryId: string,
    frame: MiotsuPushObjectiveFrame | MiotsuPushCancelFrame
  ): Promise<void> {
    if (frame.type === 'cancel') {
      this.schedule({
        kind: 'cancel',
        connection,
        objectiveId: frame.objectiveId,
        revision: frame.revision
      })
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
    await this.markReceived(connection, objective.objectiveId, objective.revision)
    this.schedule({
      kind: 'objective',
      connection,
      deliveryId,
      objectiveId: objective.objectiveId,
      revision: objective.revision,
      repository: objective.repository,
      target: objective.target,
      resume: true
    })
  }

  /** Reconnect or a settings change retries records the engine could not start for a local reason. */
  resume(connection: MiotsuBuildConnection, deliveryId: string): void {
    this.tail = this.tail
      .then(async () => {
        const records = await this.store.recordsFor(miotsuBuildConnectionKey(connection))
        for (const record of records) {
          if (
            record.stage !== 'blocked' &&
            record.stage !== 'waiting' &&
            record.stage !== 'workspace' &&
            record.stage !== 'claimed'
          ) {
            continue
          }
          this.schedule({
            kind: 'objective',
            connection,
            deliveryId,
            objectiveId: record.objectiveId,
            revision: record.revision,
            repository: null,
            target: null,
            resume: true
          })
        }
      })
      .catch(() => undefined)
  }

  async whenIdle(): Promise<void> {
    for (;;) {
      const current = this.tail
      await current
      if (current === this.tail) {
        return
      }
    }
  }

  statuses(connection: MiotsuBuildConnection): Promise<readonly MiotsuBuildStatus[]> {
    return this.store.statuses(miotsuBuildConnectionKey(connection))
  }

  /** The stream persists its cursor after this write, so a crash cannot drop a received frame. */
  private async markReceived(
    connection: MiotsuBuildConnection,
    objectiveId: string,
    revision: number
  ): Promise<void> {
    const existing = await this.store.get(miotsuBuildConnectionKey(connection), objectiveId)
    if (existing !== null && existing.revision > revision) {
      return
    }
    if (
      existing !== null &&
      existing.revision === revision &&
      (existing.stage === 'started' ||
        existing.stage === 'cancelled' ||
        existing.stage === 'done' ||
        existing.stage === 'workspace' ||
        existing.stage === 'claimed')
    ) {
      return
    }
    await this.put(connection, {
      objectiveId,
      revision,
      stage: 'waiting',
      reason: null,
      branch: existing?.branch ?? null,
      repoId: existing?.repoId ?? null,
      workspaceId: existing?.workspaceId ?? null,
      runId: existing?.runId ?? null,
      claimId: existing?.claimId ?? null
    })
  }

  private schedule(job: BuildJob): void {
    const key =
      job.kind === 'cancel'
        ? `cancel\u0000${miotsuBuildConnectionKey(job.connection)}\u0000${job.objectiveId}`
        : `objective\u0000${miotsuBuildConnectionKey(job.connection)}\u0000${job.objectiveId}\u0000${job.revision}`
    if (this.queued.has(key)) {
      return
    }
    this.queued.add(key)
    this.tail = this.tail
      .then(async () => {
        this.queued.delete(key)
        await this.run(job)
      })
      .catch(() => {
        this.queued.delete(key)
      })
  }

  private async run(job: BuildJob): Promise<void> {
    try {
      if (job.kind === 'cancel') {
        await this.cancel(job.connection, job.objectiveId, job.revision)
        return
      }
      await startObjectiveJob(this.context(), job)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await this.block(
        job.connection,
        job.objectiveId,
        job.kind === 'objective' ? job.revision : 0,
        `Kairo could not start this build: ${message}`,
        null
      )
    }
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
    if (record?.stage === 'cancelled') {
      return
    }
    // A cancel for an older frame never touches the revision Kairo holds.
    if (record !== null && record.revision !== revision) {
      return
    }
    const selection = selectionOf(connection)
    const run =
      record?.runId !== null && record?.runId !== undefined
        ? {
            runId: record.runId,
            branch: record.branch ?? '',
            repository: '',
            baseBranch: '',
            started: true
          }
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
    await this.store.put({
      ...record,
      connectionKey: miotsuBuildConnectionKey(connection),
      updatedAt: this.ports.now()
    })
    this.ports.onChanged()
  }
}
