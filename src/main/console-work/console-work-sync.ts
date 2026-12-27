// Keeps Kairo Cloud's console true to what this computer's bots are doing (ADR-0012): one whole report,
// then only what changed, and an empty one each minute so the cloud knows its copy still holds.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  CONNECTOR_WORK_AUTOMATIONS,
  CONNECTOR_WORK_HEARTBEAT_MS,
  CONNECTOR_WORK_PATH,
  type WorkRecord,
  type WorkReport
} from '../../../cloud/packages/connector-contract/src/work-messages'
import type { ConnectorCloud } from '../connector-cloud/connector-cloud'
import { SIGNED_OUT as ACCOUNT_CHANGED } from '../connector-cloud/connector-cloud-request'
import type { ConsoleHost } from './console-work-host'
import { fittingConsoleRecords } from './console-work-records'

// Long enough to gather one turn's writes, short enough that a finished task shows at once.
const CHANGE_DELAY_MS = 1_500
// A cloud without the route may be updated; a signed-out one is asked again at the next sign-in too.
const UNSUPPORTED_RETRY_MS = 60 * 60_000

const WorkOffer = lazyZodSchema(() =>
  z.object({ v: z.literal(1), takes: z.array(z.string()).optional() })
)

type Held = { epoch: string; seq: number; records: Map<string, string> }

export type ConsoleWorkSyncDeps = {
  cloud: () => Pick<ConnectorCloud, 'call' | 'signedInAccount'> | null
  read: () => Promise<WorkRecord[]>
  /** Asked for only by a cloud that says it takes them: an older one refuses the whole report. */
  automations: () => WorkRecord[]
  host: () => Promise<ConsoleHost | null>
  now?: () => number
}

export class ConsoleWorkSync {
  private account: string | null = null
  // What the cloud holds after the last report it took; null when that isn't known.
  private held: Held | null = null
  private offered = false
  private takesAutomations = false
  private askAgainAt = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private dueAt = Infinity
  private running: Promise<void> | null = null
  private changedMeanwhile = false
  private stopped = false

  constructor(private readonly deps: ConsoleWorkSyncDeps) {}

  /** Something the console shows may have changed. */
  changed(): void {
    if (this.running) {
      this.changedMeanwhile = true
      return
    }
    this.schedule(CHANGE_DELAY_MS)
  }

  /** A sign-in or a cloud that answers again: ask it at once, whatever it said before. */
  retry(): void {
    this.askAgainAt = 0
    this.changed()
  }

  stop(): void {
    this.stopped = true
    if (this.timer) {
      clearTimeout(this.timer)
    }
    this.timer = null
  }

  private readonly now = (): number => this.deps.now?.() ?? Date.now()

  private schedule(delayMs: number): void {
    const at = this.now() + delayMs
    if (this.stopped || (this.timer && this.dueAt <= at)) {
      return
    }
    if (this.timer) {
      clearTimeout(this.timer)
    }
    this.dueAt = at
    this.timer = setTimeout(() => {
      this.timer = null
      void this.run()
    }, delayMs)
    this.timer.unref?.()
  }

  /** One pass at a time, so reports leave in order. */
  run(): Promise<void> {
    this.running ??= this.pass()
      .catch((error: unknown) => {
        this.held = null
        console.warn('[console-work] could not report this computer’s work', error)
      })
      .finally(() => {
        this.running = null
        const delay = this.changedMeanwhile ? CHANGE_DELAY_MS : CONNECTOR_WORK_HEARTBEAT_MS
        this.changedMeanwhile = false
        this.schedule(delay)
      })
    return this.running
  }

  private async pass(): Promise<void> {
    const cloud = this.deps.cloud()
    const account = cloud?.signedInAccount() ?? null
    if (account !== this.account) {
      this.account = account
      this.held = null
      this.offered = false
      this.askAgainAt = 0
    }
    if (!cloud || !account || !(await this.takesWork(cloud))) {
      return
    }
    const work = await this.deps.read()
    const { records, leftOut } = fittingConsoleRecords(
      this.takesAutomations ? [...work, ...this.deps.automations()] : work
    )
    const next = new Map(records.map((record) => [record.id, JSON.stringify(record)]))
    const about = { leftOut, host: (await this.deps.host()) ?? undefined }
    if (await this.report(cloud, account, records, next, about)) {
      return
    }
    // The cloud lost its place (restored, or another run of this computer reported): start over whole.
    this.held = null
    await this.report(cloud, account, records, next, about)
  }

  private async takesWork(cloud: Pick<ConnectorCloud, 'call'>): Promise<boolean> {
    if (this.offered) {
      return true
    }
    if (this.now() < this.askAgainAt) {
      return false
    }
    const answer = await cloud.call(CONNECTOR_WORK_PATH, undefined, WorkOffer, {
      method: 'GET',
      background: true
    })
    this.offered = answer.ok
    this.takesAutomations =
      answer.ok && answer.value.takes?.includes(CONNECTOR_WORK_AUTOMATIONS) === true
    if (!answer.ok && answer.status === 404) {
      this.askAgainAt = this.now() + UNSUPPORTED_RETRY_MS
    }
    return answer.ok
  }

  /** False only when the cloud asks for a whole report. */
  private async report(
    cloud: Pick<ConnectorCloud, 'call' | 'signedInAccount'>,
    account: string,
    records: readonly WorkRecord[],
    next: Map<string, string>,
    about: Pick<WorkReport, 'leftOut' | 'host'>
  ): Promise<boolean> {
    // The account can change while the work is read; one person's work never goes to another's console.
    if (cloud.signedInAccount() !== account) {
      this.held = null
      return true
    }
    const { held } = this
    const epoch = held?.epoch ?? randomUUID()
    const seq = held ? held.seq + 1 : 0
    // Until the cloud answers, it may hold either state: only a whole report is safe after a failure.
    this.held = null
    const answer = await cloud.call(
      CONNECTOR_WORK_PATH,
      {
        v: 1,
        epoch,
        seq,
        records: held
          ? records.filter((record) => held.records.get(record.id) !== next.get(record.id))
          : records,
        removed: held ? [...held.records.keys()].filter((id) => !next.has(id)) : [],
        ...about
      },
      z.undefined(),
      {
        method: 'PUT',
        background: true,
        beforeSend: () => (cloud.signedInAccount() === account ? undefined : ACCOUNT_CHANGED)
      }
    )
    if (answer.ok) {
      this.held = { epoch, seq, records: next }
      return true
    }
    if (answer.status === 404) {
      this.offered = false
    }
    return answer.status !== 409 || seq === 0
  }
}
