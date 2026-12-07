import type {
  MiotsuSelectionArgs,
  MiotsuStoredConnection
} from '../../../shared/miotsu/miotsu-credential-types'
import type {
  MiotsuPushBot,
  MiotsuPushRegistrationResult,
  MiotsuPushStatus
} from '../../../shared/miotsu/miotsu-push-types'
import {
  MIOTSU_PUSH_DEFAULT_DISPLAY_NAME,
  MIOTSU_PUSH_FEATURE
} from '../../../shared/miotsu/miotsu-push-types'
import {
  resolveMiotsuPushAvailability,
  resolveMiotsuPushDisplayName
} from '../../../shared/miotsu/miotsu-push-availability'
import { toMiotsuConnectionStatus } from '../credentials/miotsu-connection-records'
import type { MiotsuReaderAccess } from '../issues/miotsu-issue-reference'
import {
  listMiotsuResetObjectives,
  readMiotsuResetObjective,
  registerMiotsuConsumer
} from './miotsu-push-api'
import type {
  ActiveStream,
  MiotsuPushOpenInput,
  MiotsuPushServiceDeps
} from './miotsu-push-service-types'
import { stopSelectedBuilds } from './miotsu-push-build-stop'
import { MiotsuPushStreamClient } from './miotsu-objective-stream'
import type { MiotsuPushStreamHealth } from './miotsu-push-stream-types'
import type { MiotsuBuildStatus } from '../../../shared/miotsu/miotsu-build-types'
import { pickMiotsuPushConnection } from './miotsu-push-connection-selection'
import { miotsuPushConnectionKey } from './miotsu-push-store'
import {
  describeConnections,
  miotsuPushBotRoster,
  openProductionStream,
  pushConnectionStillPresent,
  readPushToken,
  safePushDeliveryId,
  unavailableMessage
} from './miotsu-push-support'

export { miotsuPushBotRoster }

/**
 * Owns delivery registration and the one event stream for the selected connection. It registers on
 * connect, verify, app start and bot changes, and never scans the objective list for work. K2 and K3.
 */
export class MiotsuPushService {
  private readonly listeners = new Set<() => void>()
  private active: ActiveStream | null = null
  private health: MiotsuPushStreamHealth = {
    state: 'disabled',
    message: null,
    cursor: null,
    lastEventAt: null
  }
  private selected: MiotsuStoredConnection | null = null
  private deliveryId: string | null = null
  private displayName = MIOTSU_PUSH_DEFAULT_DISPLAY_NAME
  private lastRegisteredAt: string | null = null
  private refreshPromise: Promise<void> | null = null
  private refreshRequested = false
  private requestedSelection: MiotsuSelectionArgs = {}
  private stopped = false
  private resumedFor: string | null = null

  constructor(private readonly deps: MiotsuPushServiceDeps) {}

  start(): void {
    this.stopped = false
    void this.refresh()
  }

  stop(): void {
    this.stopped = true
    this.active?.client.stop()
    this.active = null
    this.health = { ...this.health, state: 'stopped', message: null }
    this.notify()
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Re-register and reconnect after connect, verify, app start or a bot change. */
  async refresh(selection: MiotsuSelectionArgs = {}): Promise<void> {
    this.requestedSelection = selection
    this.refreshRequested = true
    if (this.refreshPromise === null) {
      this.refreshPromise = this.drainRefreshes().finally(() => {
        this.refreshPromise = null
      })
    }
    return this.refreshPromise
  }

  private async drainRefreshes(): Promise<void> {
    while (this.refreshRequested) {
      this.refreshRequested = false
      await this.runRefresh(this.requestedSelection)
    }
  }

  async status(): Promise<MiotsuPushStatus> {
    const deliveryId = this.deliveryId ?? (await safePushDeliveryId(this.deps.pushStore))
    const received =
      this.selected === null
        ? []
        : await this.deps.pushStore
            .receivedFor(miotsuPushConnectionKey(this.selected))
            .catch(() => [])
    const builds: readonly MiotsuBuildStatus[] =
      this.selected === null || this.deps.buildEngine === undefined
        ? []
        : await this.deps.buildEngine.statuses(this.selected).catch(() => [])
    return {
      deliveryId,
      displayName: this.displayName,
      state: this.health.state,
      connection:
        this.selected === null
          ? null
          : {
              installationId: this.selected.installationId,
              apiOrigin: this.selected.apiOrigin,
              account: this.selected.account
            },
      message: this.health.message,
      cursor: this.health.cursor,
      lastEventAt: this.health.lastEventAt,
      lastRegisteredAt: this.lastRegisteredAt,
      received,
      builds
    }
  }

  private async runRefresh(selection: MiotsuSelectionArgs): Promise<void> {
    try {
      await this.runRefreshSafely(selection)
    } catch {
      this.stopStream()
      this.setHealth('offline', 'Kairo could not start Miotsu delivery on this computer.')
    }
  }

  private async runRefreshSafely(selection: MiotsuSelectionArgs): Promise<void> {
    if (this.stopped) {
      return
    }
    const pick = await pickMiotsuPushConnection(this.deps.credentialStore, selection)
    if (pick.kind === 'none') {
      this.selected = null
      this.stopStream()
      this.setHealth('disabled', null)
      return
    }
    if (pick.kind === 'ambiguous') {
      this.selected = null
      this.stopStream()
      this.setHealth(
        'unavailable',
        `Multiple Miotsu connections match. Choose one explicitly: ${describeConnections(pick.connections)}.`
      )
      return
    }
    const connection = pick.connection
    this.selected = connection
    const token = await readPushToken(this.deps.credentialStore, connection)
    if (token === null) {
      this.stopStream()
      this.setHealth('unavailable', 'Kairo has no readable Miotsu token for this connection.')
      return
    }
    const status = toMiotsuConnectionStatus(connection, true)
    const availability = resolveMiotsuPushAvailability(status)
    if (!availability.available) {
      this.stopStream()
      this.setHealth('unavailable', unavailableMessage(availability.reason))
      return
    }
    const deliveryId = await this.deps.pushStore.deliveryId()
    this.deliveryId = deliveryId
    this.displayName = resolveMiotsuPushDisplayName(this.deps.getMachineName())
    const connectionKey = miotsuPushConnectionKey(connection)
    const registration = await this.register(connection, token, deliveryId)
    if (!registration.ok) {
      this.stopStream()
      this.setHealth('offline', registration.error.message)
      return
    }
    this.lastRegisteredAt = registration.record.registeredAt
    this.deliveryId = registration.record.deliveryId
    const key = `${connectionKey}\u0000${registration.record.deliveryId}`
    // A disconnect can land while registration is in flight; never open a stream for a removed row.
    if (!(await pushConnectionStillPresent(this.deps.credentialStore, connection))) {
      this.selected = null
      this.stopStream()
      this.setHealth('disabled', null)
      return
    }
    if (this.active?.key === key) {
      return
    }
    this.stopStream()
    this.startStream(connection, token, registration.record.deliveryId, key)
  }

  private async register(
    connection: MiotsuStoredConnection,
    token: string,
    deliveryId: string
  ): Promise<MiotsuPushRegistrationResult> {
    const bots = this.botRoster()
    const cursor = await this.deps.pushStore.cursorFor(miotsuPushConnectionKey(connection))
    return (this.deps.api?.register ?? registerMiotsuConsumer)(
      { connection, token },
      {
        deliveryId,
        displayName: this.displayName,
        bots,
        features: [MIOTSU_PUSH_FEATURE],
        ...(cursor === null ? {} : { cursor })
      }
    )
  }

  private startStream(
    connection: MiotsuStoredConnection,
    token: string,
    deliveryId: string,
    key: string
  ): void {
    const access: MiotsuReaderAccess = { connection, token }
    this.resumedFor = null
    const client = new MiotsuPushStreamClient({
      store: this.deps.pushStore,
      connection,
      deliveryId,
      open: (input: MiotsuPushOpenInput) =>
        (this.deps.api?.open ?? openProductionStream)(access, {
          ...input,
          deliveryId
        }),
      listReset: (input) => (this.deps.api?.listReset ?? listMiotsuResetObjectives)(access, input),
      readReset: (objectiveId) =>
        (this.deps.api?.readReset ?? readMiotsuResetObjective)(access, objectiveId),
      onHealth: (health) => {
        this.setHealth(health.state, health.message, health)
        if (health.state === 'connected' && this.resumedFor !== key) {
          this.resumedFor = key
          this.deps.buildEngine?.resume(connection, deliveryId)
        }
      },
      onFrame: async (frame) => {
        if (frame.type === 'objective' || frame.type === 'cancel') {
          await this.deps.buildEngine?.enqueueFrame(connection, deliveryId, frame)
        }
      },
      onResetObjective: async (objective) => {
        await this.deps.buildEngine?.enqueueObjective(connection, deliveryId, objective)
      },
      onFinished: () => {
        if (this.active?.client === client) {
          this.active = null
        }
      },
      ...(this.deps.now === undefined ? {} : { now: this.deps.now }),
      ...(this.deps.random === undefined ? {} : { random: this.deps.random }),
      ...(this.deps.sleep === undefined ? {} : { sleep: this.deps.sleep }),
      ...(this.deps.heartbeatTimeoutOverrideMs === undefined
        ? {}
        : { heartbeatTimeoutOverrideMs: this.deps.heartbeatTimeoutOverrideMs })
    })
    this.active = { key, client, connection }
    void client.start().catch(() => {
      this.setHealth('offline', 'Kairo could not start the Miotsu event stream.')
    })
  }

  /** A settings change retries builds that only a local gap blocked. */
  resumeBuilds(): void {
    if (this.active !== null && this.deliveryId !== null) {
      this.deps.buildEngine?.resume(this.active.connection, this.deliveryId)
    }
  }

  stopRunningBuilds(): void {
    stopSelectedBuilds(this.deps.buildEngine, this.selected)
  }

  private stopStream(): void {
    this.resumedFor = null
    this.active?.client.stop()
    this.active = null
  }

  private setHealth(
    state: MiotsuPushStatus['state'],
    message: string | null,
    health?: MiotsuPushStreamHealth
  ): void {
    this.health = {
      state,
      message,
      cursor: health?.cursor ?? this.health.cursor,
      lastEventAt: health?.lastEventAt ?? this.health.lastEventAt
    }
    this.notify()
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener()
    }
  }

  private botRoster(): readonly MiotsuPushBot[] {
    return miotsuPushBotRoster(this.deps.getBots())
  }
}
