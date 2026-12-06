import type {
  MiotsuPushCancelFrame,
  MiotsuPushObjectiveFrame
} from '../../../shared/miotsu/miotsu-push-types'
import type { MiotsuBuildConnection } from './miotsu-build-objective-types'

export type MiotsuJobEvent =
  | {
      kind: 'frame'
      connection: MiotsuBuildConnection
      deliveryId: string
      frame: MiotsuPushObjectiveFrame
    }
  | { kind: 'revision'; connection: MiotsuBuildConnection; objectiveId: string; revision: number }
  | { kind: 'cancel'; connection: MiotsuBuildConnection; frame: MiotsuPushCancelFrame }
  | {
      kind: 'advance'
      connection: MiotsuBuildConnection
      objectiveId: string
      revision: number
      runId: string
    }

export type MiotsuJobGuard = Readonly<{
  /** The newest revision admitted to this job; an older event must stop at the next checkpoint. */
  revision: number
  isCurrent: () => boolean
}>

type Handler = (event: MiotsuJobEvent, guard: MiotsuJobGuard) => Promise<void>

/**
 * One mailbox per (connection, objective). Every input for a job is serialized here, so a frame,
 * a cancel and a scheduler advance can never run the same job at once. A newer revision is visible
 * to an in-flight handler immediately, before its event reaches the front of the queue.
 */
export class MiotsuJobRunner {
  private readonly tails = new Map<string, Promise<void>>()
  private readonly latest = new Map<string, number>()

  constructor(private readonly handler: Handler) {}

  noteRevision(key: string, revision: number): void {
    const current = this.latest.get(key) ?? 0
    if (revision > current) {
      this.latest.set(key, revision)
    }
  }

  currentRevision(key: string): number {
    return this.latest.get(key) ?? 0
  }

  guard(key: string, revision: number): MiotsuJobGuard {
    return {
      revision,
      isCurrent: () => (this.latest.get(key) ?? revision) <= revision
    }
  }

  submit(key: string, event: MiotsuJobEvent): void {
    if (event.kind === 'frame') {
      this.noteRevision(key, event.frame.revision)
    }
    const revision =
      event.kind === 'frame' || event.kind === 'cancel' ? event.frame.revision : event.revision
    const tail = this.tails.get(key) ?? Promise.resolve()
    const next = tail
      .then(() => this.handler(event, this.guard(key, revision)))
      .catch(() => undefined)
    this.tails.set(key, next)
    void next.finally(() => {
      if (this.tails.get(key) === next) {
        this.tails.delete(key)
      }
    })
  }

  async whenIdle(): Promise<void> {
    for (;;) {
      const pending = [...this.tails.values()]
      if (pending.length === 0) {
        return
      }
      await Promise.all(pending)
      if (this.tails.size === 0) {
        return
      }
    }
  }
}
