import type { Bot } from '../../../shared/bot-types'
import type {
  MiotsuSelectionArgs,
  MiotsuStoredConnection
} from '../../../shared/miotsu/miotsu-credential-types'
import type {
  MiotsuPushBot,
  MiotsuPushRegistrationResult,
  MiotsuPushResetListResult,
  MiotsuPushResetReadResult,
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
import type { MiotsuCredentialStore } from '../credentials/miotsu-credential-store'
import { toMiotsuConnectionStatus } from '../credentials/miotsu-connection-records'
import type { MiotsuReaderAccess } from '../issues/miotsu-issue-reference'
import {
  listMiotsuResetObjectives,
  readMiotsuResetObjective,
  registerMiotsuConsumer,
  type MiotsuPushOpenResult
} from './miotsu-push-api'
import { MiotsuPushStreamClient, type MiotsuPushStreamHealth } from './miotsu-objective-stream'
import type { MiotsuPushStore } from './miotsu-push-store'
import { miotsuPushConnectionKey } from './miotsu-push-store'
import {
  miotsuPushBotRoster,
  openProductionStream,
  unavailableMessage
} from './miotsu-push-support'

export type MiotsuPushOpenInput = Readonly<{ cursor: string | null; signal: AbortSignal }>

export type MiotsuPushApi = Readonly<{
  register: (
    access: MiotsuReaderAccess,
    registration: Parameters<typeof registerMiotsuConsumer>[1]
  ) => ReturnType<typeof registerMiotsuConsumer>
  open: (
    access: MiotsuReaderAccess,
    input: MiotsuPushOpenInput & { deliveryId: string }
  ) => Promise<MiotsuPushOpenResult>
  listReset: (
    access: MiotsuReaderAccess,
    input: Parameters<typeof listMiotsuResetObjectives>[1]
  ) => Promise<MiotsuPushResetListResult>
  readReset: (access: MiotsuReaderAccess, objectiveId: string) => Promise<MiotsuPushResetReadResult>
}>

export { miotsuPushBotRoster }

export type MiotsuPushServiceDeps = Readonly<{
  credentialStore: Pick<MiotsuCredentialStore, 'listConnections' | 'readToken'>
  pushStore: MiotsuPushStore
  getBots: () => readonly Pick<Bot, 'id' | 'name' | 'agent'>[]
  getMachineName: () => string
  api?: Partial<MiotsuPushApi>
  now?: () => number
  random?: () => number
  heartbeatTimeoutOverrideMs?: number
}>

type ActiveStream = {
  key: string
  client: MiotsuPushStreamClient
  connection: MiotsuStoredConnection
}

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
  private stopped = false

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
    if (this.refreshPromise !== null) {
      await this.refreshPromise
      return
    }
    this.refreshPromise = this.runRefresh(selection).finally(() => {
      this.refreshPromise = null
    })
    return this.refreshPromise
  }

  async status(): Promise<MiotsuPushStatus> {
    const deliveryId = this.deliveryId ?? (await this.safeDeliveryId())
    const received =
      this.selected === null
        ? []
        : await this.deps.pushStore
            .receivedFor(miotsuPushConnectionKey(this.selected))
            .catch(() => [])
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
      received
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
    const connection = await this.pickConnection(selection)
    if (connection === null) {
      this.selected = null
      this.stopStream()
      this.setHealth('disabled', null)
      return
    }
    this.selected = connection
    const token = await this.safeToken(connection)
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
    if (this.active?.key === key) {
      this.setHealth(this.health.state === 'connected' ? 'connected' : 'connecting', null)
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
      onHealth: (health) => this.setHealth(health.state, health.message, health),
      ...(this.deps.now === undefined ? {} : { now: this.deps.now }),
      ...(this.deps.random === undefined ? {} : { random: this.deps.random }),
      ...(this.deps.heartbeatTimeoutOverrideMs === undefined
        ? {}
        : { heartbeatTimeoutOverrideMs: this.deps.heartbeatTimeoutOverrideMs })
    })
    this.active = { key, client, connection }
    void client.start().catch(() => {
      this.setHealth('offline', 'Kairo could not start the Miotsu event stream.')
    })
  }

  private stopStream(): void {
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

  private async pickConnection(
    selection: MiotsuSelectionArgs
  ): Promise<MiotsuStoredConnection | null> {
    const connections = await this.deps.credentialStore.listConnections().catch(() => [])
    return (
      connections.find(
        (connection) =>
          (selection.installationId === undefined ||
            connection.installationId === selection.installationId) &&
          (selection.apiOrigin === undefined || connection.apiOrigin === selection.apiOrigin) &&
          (selection.account === undefined || connection.account === selection.account)
      ) ?? null
    )
  }

  private async safeToken(connection: MiotsuStoredConnection): Promise<string | null> {
    try {
      return await this.deps.credentialStore.readToken({
        installationId: connection.installationId,
        apiOrigin: connection.apiOrigin,
        account: connection.account
      })
    } catch {
      return null
    }
  }

  private async safeDeliveryId(): Promise<string> {
    return this.deps.pushStore.deliveryId().catch(() => 'kairo-unavailable')
  }
}
