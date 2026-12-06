import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { inCredentialFileOrder, stageCredentialFile } from '../../credentials/credential-file-io'

const MAILBOX_FILE = 'job-mailbox.json'

export type MiotsuJobFrame = Readonly<{
  revision: number
  status: string
  repository: string | null
  target: string | null
  deliveryId: string
}>

export type MiotsuJobCancel = Readonly<{
  revision: number
  cancelledAt: string
}>

export type MiotsuJobMailbox = Readonly<{
  frame?: MiotsuJobFrame
  cancel?: MiotsuJobCancel
}>

type StoredMailbox = {
  version: 1
  jobs: Record<string, Record<string, MiotsuJobMailbox>>
}

/** Durable per-job events; the stream writes here before it advances its cursor. */
export class MiotsuJobMailboxStore {
  private readonly path: string

  constructor(options: { baseDirectory: string }) {
    this.path = join(options.baseDirectory, 'miotsu', MAILBOX_FILE)
  }

  async recordFrame(
    connectionKey: string,
    objectiveId: string,
    frame: MiotsuJobFrame
  ): Promise<void> {
    await this.update((state) => {
      const jobs = state.jobs[connectionKey] ?? {}
      const current = jobs[objectiveId]
      if (current?.frame !== undefined && current.frame.revision > frame.revision) {
        return state
      }
      if (current?.cancel !== undefined && current.cancel.revision >= frame.revision) {
        return state
      }
      return {
        ...state,
        jobs: {
          ...state.jobs,
          [connectionKey]: { ...jobs, [objectiveId]: { frame } }
        }
      }
    })
  }

  async recordCancel(
    connectionKey: string,
    objectiveId: string,
    cancel: MiotsuJobCancel
  ): Promise<void> {
    await this.update((state) => {
      const jobs = state.jobs[connectionKey] ?? {}
      const current = jobs[objectiveId]
      if (current?.cancel !== undefined && current.cancel.revision > cancel.revision) {
        return state
      }
      return {
        ...state,
        jobs: {
          ...state.jobs,
          [connectionKey]: { ...jobs, [objectiveId]: { ...current, cancel } }
        }
      }
    })
  }

  async read(connectionKey: string, objectiveId: string): Promise<MiotsuJobMailbox | null> {
    return (await this.state()).jobs[connectionKey]?.[objectiveId] ?? null
  }

  async jobsFor(connectionKey: string): Promise<readonly string[]> {
    return Object.keys((await this.state()).jobs[connectionKey] ?? {})
  }

  async clearFrame(connectionKey: string, objectiveId: string, revision: number): Promise<void> {
    await this.update((state) => {
      const jobs = state.jobs[connectionKey] ?? {}
      const current = jobs[objectiveId]
      if (current?.frame === undefined || current.frame.revision !== revision) {
        return state
      }
      const next = { ...current }
      delete next.frame
      const entries = Object.entries({ ...jobs, [objectiveId]: next }).filter(
        ([, mailbox]) => mailbox.frame !== undefined || mailbox.cancel !== undefined
      )
      // Never evict a pending frame or cancel: the stream already advanced its cursor.
      return {
        ...state,
        jobs: {
          ...state.jobs,
          [connectionKey]: Object.fromEntries(entries)
        }
      }
    })
  }

  async clearCancel(connectionKey: string, objectiveId: string, revision: number): Promise<void> {
    await this.update((state) => {
      const jobs = state.jobs[connectionKey] ?? {}
      const current = jobs[objectiveId]
      if (current?.cancel === undefined || current.cancel.revision !== revision) {
        return state
      }
      const next = { ...current }
      delete next.cancel
      return {
        ...state,
        jobs: {
          ...state.jobs,
          [connectionKey]: { ...jobs, [objectiveId]: next }
        }
      }
    })
  }

  private async state(): Promise<StoredMailbox> {
    return inCredentialFileOrder(this.path, () => this.loadOrCreate())
  }

  private async loadOrCreate(): Promise<StoredMailbox> {
    const state = await this.readState()
    if (state !== null) {
      return state
    }
    const created: StoredMailbox = { version: 1, jobs: {} }
    await this.writeState(created)
    return created
  }

  private async readState(): Promise<StoredMailbox | null> {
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

  private update(mutate: (state: StoredMailbox) => StoredMailbox): Promise<void> {
    return inCredentialFileOrder(this.path, async () => {
      const state = await this.loadOrCreate()
      await this.writeState(mutate(state))
    })
  }

  private writeState(state: StoredMailbox): Promise<void> {
    return stageCredentialFile(this.path, JSON.stringify(state, null, 2), {
      createDirectory: true,
      syncFile: true
    }).then(() => undefined)
  }
}

function parseState(value: unknown): StoredMailbox {
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.jobs)) {
    throw new Error('unsupported job mailbox')
  }
  const jobs: Record<string, Record<string, MiotsuJobMailbox>> = {}
  for (const [connectionKey, entries] of Object.entries(value.jobs)) {
    if (!isRecord(entries)) {
      continue
    }
    const parsed: Record<string, MiotsuJobMailbox> = {}
    for (const [objectiveId, mailbox] of Object.entries(entries)) {
      if (!isRecord(mailbox)) {
        continue
      }
      const frame = parseFrame(mailbox.frame)
      const cancel = parseCancel(mailbox.cancel)
      if (frame !== null || cancel !== null) {
        parsed[objectiveId] = {
          ...(frame === null ? {} : { frame }),
          ...(cancel === null ? {} : { cancel })
        }
      }
    }
    jobs[connectionKey] = parsed
  }
  return { version: 1, jobs }
}

function parseFrame(value: unknown): MiotsuJobFrame | null {
  if (!isRecord(value) || typeof value.revision !== 'number') {
    return null
  }
  return {
    revision: value.revision,
    status: typeof value.status === 'string' ? value.status : 'available',
    repository: typeof value.repository === 'string' ? value.repository : null,
    target: typeof value.target === 'string' ? value.target : null,
    deliveryId: typeof value.deliveryId === 'string' ? value.deliveryId : ''
  }
}

function parseCancel(value: unknown): MiotsuJobCancel | null {
  if (!isRecord(value) || typeof value.revision !== 'number') {
    return null
  }
  return {
    revision: value.revision,
    cancelledAt: typeof value.cancelledAt === 'string' ? value.cancelledAt : ''
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}
