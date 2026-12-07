import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { inCredentialFileOrder, stageCredentialFile } from '../../credentials/credential-file-io'
import type { MiotsuBuildStatus } from '../../../shared/miotsu/miotsu-build-types'

const BUILD_FILE = 'build-state.json'
const MAX_RECORDS_PER_CONNECTION = 200

/** What the engine did, beyond what Miotsu reports. A crash leaves the last written stage. */
export type MiotsuBuildStage =
  | 'waiting'
  | 'workspace'
  | 'claimed'
  | 'started'
  | 'stopping'
  | 'blocked'
  | 'done'
  | 'cancelled'

export type MiotsuBuildRecord = Readonly<{
  connectionKey: string
  objectiveId: string
  revision: number
  stage: MiotsuBuildStage
  reason: string | null
  branch: string | null
  repoId: string | null
  workspaceId: string | null
  runId: string | null
  claimId: string | null
  updatedAt: string
}>

type StoredBuildState = {
  version: 1
  records: Record<string, Record<string, MiotsuBuildRecord>>
}

export type MiotsuBuildStoreOptions = Readonly<{
  /** Kairo's user-wide application home; the store owns a `miotsu` child. */
  baseDirectory: string
}>

/** Durable per-objective engine state; it is the crash-recovery and duplicate-frame guard. */
export class MiotsuBuildStore {
  private readonly path: string

  constructor(options: MiotsuBuildStoreOptions) {
    this.path = join(options.baseDirectory, 'miotsu', BUILD_FILE)
  }

  async get(connectionKey: string, objectiveId: string): Promise<MiotsuBuildRecord | null> {
    return (await this.state()).records[connectionKey]?.[objectiveId] ?? null
  }

  async recordsFor(connectionKey: string): Promise<readonly MiotsuBuildRecord[]> {
    return Object.values((await this.state()).records[connectionKey] ?? {}).sort((left, right) =>
      right.updatedAt.localeCompare(left.updatedAt)
    )
  }

  async put(record: MiotsuBuildRecord): Promise<void> {
    await this.update((state) => {
      const current = state.records[record.connectionKey] ?? {}
      const next = { ...current, [record.objectiveId]: record }
      const bounded = Object.fromEntries(
        Object.values(next)
          .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
          .slice(0, MAX_RECORDS_PER_CONNECTION)
          .map((entry) => [entry.objectiveId, entry])
      )
      return { ...state, records: { ...state.records, [record.connectionKey]: bounded } }
    })
  }

  /** An older in-flight job never overwrites a newer revision row. */
  async putIfCurrent(record: MiotsuBuildRecord): Promise<boolean> {
    let written = false
    await this.update((state) => {
      const current = state.records[record.connectionKey]?.[record.objectiveId]
      if (current !== undefined && current.revision > record.revision) {
        return state
      }
      written = true
      const connectionRecords = state.records[record.connectionKey] ?? {}
      const next = { ...connectionRecords, [record.objectiveId]: record }
      const bounded = Object.fromEntries(
        Object.values(next)
          .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
          .slice(0, MAX_RECORDS_PER_CONNECTION)
          .map((entry) => [entry.objectiveId, entry])
      )
      return { ...state, records: { ...state.records, [record.connectionKey]: bounded } }
    })
    return written
  }

  async statuses(connectionKey: string): Promise<readonly MiotsuBuildStatus[]> {
    return (await this.recordsFor(connectionKey)).flatMap((record) =>
      record.stage === 'cancelled' || record.stage === 'done'
        ? []
        : [
            {
              objectiveId: record.objectiveId,
              revision: record.revision,
              phase:
                record.stage === 'blocked'
                  ? 'blocked'
                  : record.stage === 'stopping'
                    ? 'stopping'
                    : record.stage === 'started'
                      ? 'running'
                      : record.stage === 'claimed'
                        ? 'starting'
                        : record.stage === 'workspace'
                          ? 'starting'
                          : 'waiting',
              reason: record.reason,
              branch: record.branch,
              workspaceId: record.workspaceId,
              updatedAt: record.updatedAt
            } satisfies MiotsuBuildStatus
          ]
    )
  }

  private async state(): Promise<StoredBuildState> {
    return inCredentialFileOrder(this.path, () => this.loadOrCreate())
  }

  private async loadOrCreate(): Promise<StoredBuildState> {
    const state = await this.readState()
    if (state !== null) {
      return state
    }
    const created: StoredBuildState = { version: 1, records: {} }
    await this.writeState(created)
    return created
  }

  private async readState(): Promise<StoredBuildState | null> {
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

  private update(mutate: (state: StoredBuildState) => StoredBuildState): Promise<void> {
    return inCredentialFileOrder(this.path, async () => {
      const state = await this.loadOrCreate()
      await this.writeState(mutate(state))
    })
  }

  private writeState(state: StoredBuildState): Promise<void> {
    return stageCredentialFile(this.path, JSON.stringify(state, null, 2), {
      createDirectory: true,
      syncFile: true
    }).then(() => undefined)
  }
}

export function miotsuBuildConnectionKey(
  connection: Readonly<{
    installationId: string
    apiOrigin: string
    account: string
  }>
): string {
  return `${connection.installationId}\u0000${connection.apiOrigin}\u0000${connection.account}`
}

function parseState(value: unknown): StoredBuildState {
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.records)) {
    throw new Error('unsupported build state')
  }
  const records: Record<string, Record<string, MiotsuBuildRecord>> = {}
  for (const [connectionKey, entries] of Object.entries(value.records)) {
    if (!isRecord(entries)) {
      continue
    }
    const parsed: Record<string, MiotsuBuildRecord> = {}
    for (const record of Object.values(entries)) {
      if (isBuildRecord(record, connectionKey)) {
        parsed[record.objectiveId] = record
      }
    }
    records[connectionKey] = parsed
  }
  return { version: 1, records }
}

function isBuildRecord(value: unknown, connectionKey: string): value is MiotsuBuildRecord {
  if (!isRecord(value)) {
    return false
  }
  return (
    value.connectionKey === connectionKey &&
    typeof value.objectiveId === 'string' &&
    typeof value.revision === 'number' &&
    (value.stage === 'waiting' ||
      value.stage === 'workspace' ||
      value.stage === 'claimed' ||
      value.stage === 'started' ||
      value.stage === 'stopping' ||
      value.stage === 'blocked' ||
      value.stage === 'done' ||
      value.stage === 'cancelled') &&
    (value.reason === null || typeof value.reason === 'string') &&
    (value.branch === null || typeof value.branch === 'string') &&
    (value.repoId === null || typeof value.repoId === 'string') &&
    (value.workspaceId === null || typeof value.workspaceId === 'string') &&
    (value.runId === null || typeof value.runId === 'string') &&
    (value.claimId === null || typeof value.claimId === 'string') &&
    typeof value.updatedAt === 'string'
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}
