import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { inCredentialFileOrder, stageCredentialFile } from '../../credentials/credential-file-io'
import type { MiotsuPushReceivedObjective } from '../../../shared/miotsu/miotsu-push-types'

const PUSH_FILE = 'push.json'
const MAX_RECEIVED_PER_CONNECTION = 200

type StoredPushState = {
  version: 1
  deliveryId: string
  cursors: Record<string, string>
  received: Record<string, Record<string, MiotsuPushReceivedObjective>>
}

export type MiotsuPushStoreOptions = Readonly<{
  /** Kairo's user-wide application home; the store owns a `miotsu` child. */
  baseDirectory: string
}>

/** One stable delivery id per profile, plus the last server cursor and received display rows. */
export class MiotsuPushStore {
  private readonly path: string

  constructor(options: MiotsuPushStoreOptions) {
    this.path = join(options.baseDirectory, 'miotsu', PUSH_FILE)
  }

  async deliveryId(): Promise<string> {
    return (await this.state()).deliveryId
  }

  async cursorFor(connectionKey: string): Promise<string | null> {
    return (await this.state()).cursors[connectionKey] ?? null
  }

  async setCursor(connectionKey: string, cursor: string): Promise<void> {
    await this.update((state) => ({
      ...state,
      cursors: { ...state.cursors, [connectionKey]: cursor }
    }))
  }

  async receivedFor(connectionKey: string): Promise<readonly MiotsuPushReceivedObjective[]> {
    const records = (await this.state()).received[connectionKey] ?? {}
    return Object.values(records).sort((left, right) =>
      right.receivedAt.localeCompare(left.receivedAt)
    )
  }

  async received(
    connectionKey: string,
    objectiveId: string
  ): Promise<MiotsuPushReceivedObjective | null> {
    return (await this.state()).received[connectionKey]?.[objectiveId] ?? null
  }

  async putReceived(connectionKey: string, objective: MiotsuPushReceivedObjective): Promise<void> {
    await this.update((state) => {
      const current = state.received[connectionKey] ?? {}
      const next = { ...current, [objective.objectiveId]: objective }
      const bounded = Object.fromEntries(
        Object.values(next)
          .sort((left, right) => right.receivedAt.localeCompare(left.receivedAt))
          .slice(0, MAX_RECEIVED_PER_CONNECTION)
          .map((entry) => [entry.objectiveId, entry])
      )
      return { ...state, received: { ...state.received, [connectionKey]: bounded } }
    })
  }

  async dropReceived(connectionKey: string, objectiveId: string): Promise<void> {
    await this.update((state) => {
      const current = state.received[connectionKey]
      if (current === undefined || current[objectiveId] === undefined) {
        return state
      }
      const next = { ...current }
      delete next[objectiveId]
      return { ...state, received: { ...state.received, [connectionKey]: next } }
    })
  }

  private async state(): Promise<StoredPushState> {
    return inCredentialFileOrder(this.path, () => this.loadOrCreate())
  }

  private async loadOrCreate(): Promise<StoredPushState> {
    const state = await this.readState()
    if (state !== null) {
      return state
    }
    const created = emptyState(randomUUID())
    await this.writeState(created)
    return created
  }

  private async readState(): Promise<StoredPushState | null> {
    let text: string
    try {
      text = await readFile(this.path, 'utf-8')
    } catch (error) {
      if (isMissingFile(error)) {
        return null
      }
      throw error
    }
    try {
      return parseState(JSON.parse(text))
    } catch {
      return null
    }
  }

  private update(mutate: (state: StoredPushState) => StoredPushState): Promise<void> {
    return inCredentialFileOrder(this.path, async () => {
      const state = await this.loadOrCreate()
      await this.writeState(mutate(state))
    })
  }

  private writeState(state: StoredPushState): Promise<void> {
    return stageCredentialFile(this.path, JSON.stringify(state, null, 2), {
      createDirectory: true,
      syncFile: true
    }).then(() => undefined)
  }
}

export function miotsuPushConnectionKey(
  connection: Readonly<{ installationId: string; apiOrigin: string; account: string }>
): string {
  return `${connection.installationId}\u0000${connection.apiOrigin}\u0000${connection.account}`
}

function emptyState(deliveryUuid: string): StoredPushState {
  return {
    version: 1,
    deliveryId: `kairo-${deliveryUuid}`,
    cursors: {},
    received: {}
  }
}

function parseState(value: unknown): StoredPushState {
  if (!isRecord(value) || value.version !== 1) {
    throw new Error('unsupported push state')
  }
  if (typeof value.deliveryId !== 'string' || !/^[A-Za-z0-9._~-]{1,200}$/u.test(value.deliveryId)) {
    throw new Error('invalid delivery id')
  }
  const cursors: Record<string, string> = {}
  if (isRecord(value.cursors)) {
    for (const [key, cursor] of Object.entries(value.cursors)) {
      if (typeof cursor === 'string' && cursor.length > 0 && cursor.length <= 2048) {
        cursors[key] = cursor
      }
    }
  }
  const received: Record<string, Record<string, MiotsuPushReceivedObjective>> = {}
  if (isRecord(value.received)) {
    for (const [connectionKey, records] of Object.entries(value.received)) {
      if (!isRecord(records)) {
        continue
      }
      const entries: Record<string, MiotsuPushReceivedObjective> = {}
      for (const record of Object.values(records)) {
        if (isReceivedObjective(record)) {
          entries[record.objectiveId] = record
        }
      }
      received[connectionKey] = entries
    }
  }
  return { version: 1, deliveryId: value.deliveryId, cursors, received }
}

function isReceivedObjective(value: unknown): value is MiotsuPushReceivedObjective {
  if (!isRecord(value)) {
    return false
  }
  return (
    typeof value.objectiveId === 'string' &&
    typeof value.revision === 'number' &&
    typeof value.status === 'string' &&
    typeof value.graphVersion === 'string' &&
    (value.target === null || typeof value.target === 'string') &&
    (value.repository === null || typeof value.repository === 'string') &&
    (value.baseBranch === null || typeof value.baseBranch === 'string') &&
    Array.isArray(value.issueRefs) &&
    (value.source === 'stream' || value.source === 'reset') &&
    typeof value.receivedAt === 'string' &&
    (value.cancelledAt === null || typeof value.cancelledAt === 'string')
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}
