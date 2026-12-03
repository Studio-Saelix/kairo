import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'

/** The newest accepted signed feed, kept even when its rollout override expires. */
export type RolloutWatermark = { issuedAt: string; digest: string }

/** The active signed rollout override, expired only by its own expiry. */
export type RolloutOverrideFile = RolloutWatermark & { expiresAt: string; config: unknown }

export type RolloutStateFile = {
  watermark: RolloutWatermark | null
  override: RolloutOverrideFile | null
}

const CACHE_FILE = 'rollout-flags.json'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readWatermark(value: unknown): RolloutWatermark | null {
  if (!isRecord(value)) {
    return null
  }
  const { issuedAt, digest } = value
  if (typeof issuedAt !== 'string' || typeof digest !== 'string') {
    return null
  }
  return Number.isFinite(Date.parse(issuedAt)) ? { issuedAt, digest } : null
}

function readOverride(value: unknown): RolloutOverrideFile | null {
  if (!isRecord(value)) {
    return null
  }
  const { issuedAt, expiresAt, digest, config } = value
  if (typeof issuedAt !== 'string' || typeof expiresAt !== 'string') {
    return null
  }
  if (Date.parse(issuedAt) >= Date.parse(expiresAt)) {
    return null
  }
  return { issuedAt, expiresAt, digest: typeof digest === 'string' ? digest : '', config }
}

/** Reads the cache, accepting the older bare-override shape as a watermark plus override. */
export function parseRolloutState(value: unknown): RolloutStateFile | null {
  if (!isRecord(value)) {
    return null
  }
  if ('watermark' in value || 'override' in value) {
    return { watermark: readWatermark(value.watermark), override: readOverride(value.override) }
  }
  const legacy = readOverride(value)
  if (!legacy) {
    return null
  }
  return {
    watermark: { issuedAt: legacy.issuedAt, digest: legacy.digest },
    override: legacy
  }
}

export async function readRolloutState(): Promise<{
  text: string
  state: RolloutStateFile
} | null> {
  try {
    const text = await readFile(join(getCanonicalUserDataPath(), CACHE_FILE), 'utf8')
    const state = parseRolloutState(JSON.parse(text))
    return state ? { text, state } : null
  } catch {
    return null
  }
}

export async function writeRolloutState(state: RolloutStateFile): Promise<string> {
  const text = JSON.stringify(state)
  const target = join(getCanonicalUserDataPath(), CACHE_FILE)
  const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(tmp, text, 'utf8')
    await rename(tmp, target)
    return text
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => undefined)
    throw error
  }
}
