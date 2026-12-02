/**
 * Server-side kill switches and percent cohorts, carried by the update-campaign payload Orca already
 * polls (`nudge.json`). Older builds ignore the block. A flag falls back to its baked value when the
 * block is absent, invalid, or out of the entry's version range, so the payload only moves what it names.
 */
import { createHash, randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { compareVersions, isPrereleaseVersion, isValidVersion } from '../releases/updater-fallback'

export const ROLLOUT_FLAG_NAMES = ['mac-menu-bar-helper', 'journal-stored-output-writes'] as const
export type RolloutFlagName = (typeof ROLLOUT_FLAG_NAMES)[number]

// A flag on everywhere has only its kill switch: `on` at any percent changes nothing.
// Kairo keeps the macOS menu-bar helper outside the main process by default.
const BAKED_ON: ReadonlySet<RolloutFlagName> = new Set([
  'mac-menu-bar-helper',
  'journal-stored-output-writes'
])

/** Prerelease (hourly/team) builds dogfood each flip before any stable percentage. */
export function bakedRolloutFlag(name: RolloutFlagName, appVersion: string): boolean {
  return BAKED_ON.has(name) || isPrereleaseVersion(appVersion)
}

// Why not strict: a newer server may add fields; an entry this build can't read falls back alone.
const rolloutFlagEntrySchema = lazyZodSchema(() =>
  z
    .object({
      // `off` is the kill switch; `on` admits `percent` of installs; `default` defers to the build.
      state: z.enum(['default', 'off', 'on']),
      percent: z.number().min(0).max(100).optional(),
      minVersion: z.string().refine(isValidVersion).optional(),
      maxVersion: z.string().refine(isValidVersion).optional()
    })
    .refine(
      (entry) =>
        entry.minVersion === undefined ||
        entry.maxVersion === undefined ||
        compareVersions(entry.minVersion, entry.maxVersion) <= 0
    )
)

export type RolloutFlagEntry = z.infer<typeof rolloutFlagEntrySchema>
export type RolloutConfig = Partial<Record<RolloutFlagName, RolloutFlagEntry>>

const campaignRolloutSchema = lazyZodSchema(() =>
  z.object({
    rollout: z.object({
      version: z.literal(1),
      flags: z.record(z.string(), z.unknown())
    })
  })
)

/** Per flag: a readable entry, 'keep' (unreadable, keeps the earlier one), or absent (removed). */
type RolloutPatch = Partial<Record<RolloutFlagName, RolloutFlagEntry | 'keep'>>

function parseRolloutPatch(payload: unknown): RolloutPatch | null {
  const campaign = campaignRolloutSchema.safeParse(payload)
  if (!campaign.success) {
    return null
  }
  const patch: RolloutPatch = {}
  for (const name of ROLLOUT_FLAG_NAMES) {
    const raw = campaign.data.rollout.flags[name]
    if (raw !== undefined) {
      const parsed = rolloutFlagEntrySchema.safeParse(raw)
      patch[name] = parsed.success ? parsed.data : 'keep'
    }
  }
  return patch
}

function applyRolloutPatch(patch: RolloutPatch, previous: RolloutConfig | null): RolloutConfig {
  const config: RolloutConfig = {}
  for (const name of ROLLOUT_FLAG_NAMES) {
    const entry = patch[name] === 'keep' ? previous?.[name] : patch[name]
    if (entry) {
      config[name] = entry
    }
  }
  return config
}

/** The patch equal to applying `older` and then `newer`. */
function foldRolloutPatches(older: RolloutPatch, newer: RolloutPatch): RolloutPatch {
  const folded: RolloutPatch = {}
  for (const name of ROLLOUT_FLAG_NAMES) {
    const entry = newer[name] === 'keep' ? older[name] : newer[name]
    if (entry) {
      folded[name] = entry
    }
  }
  return folded
}

/** Reads the optional `rollout` block; an unreadable entry keeps `previous`'s so a typo can't drop a kill switch. */
export function parseRolloutConfig(
  payload: unknown,
  previous: RolloutConfig | null = null
): RolloutConfig | null {
  const patch = parseRolloutPatch(payload)
  return patch ? applyRolloutPatch(patch, previous) : null
}

/** Stable per install and flag in [0, 100); salting by flag keeps cohorts independent. */
export function rolloutBucket(installId: string, name: RolloutFlagName): number {
  const digest = createHash('sha256').update(`${name}:${installId}`).digest()
  return (digest.readUInt32BE(0) % 10_000) / 100
}

export type RolloutFlagContext = {
  config: RolloutConfig | null
  appVersion: string
  installId: string | null
}

export function resolveRolloutFlag(name: RolloutFlagName, context: RolloutFlagContext): boolean {
  const baked = bakedRolloutFlag(name, context.appVersion)
  const entry = context.config?.[name]
  if (!entry || entry.state === 'default' || !isValidVersion(context.appVersion)) {
    return baked
  }
  if (
    (entry.minVersion !== undefined && compareVersions(context.appVersion, entry.minVersion) < 0) ||
    (entry.maxVersion !== undefined && compareVersions(context.appVersion, entry.maxVersion) > 0)
  ) {
    return baked
  }
  if (entry.state === 'off') {
    return false
  }
  const percent = entry.percent ?? 100
  // A stable percentage narrows stable builds only; prerelease builds keep dogfooding.
  if (percent >= 100 || baked) {
    return true
  }
  // Why baked without an id: an unbucketable install must not join every cohort at once.
  return context.installId ? rolloutBucket(context.installId, name) < percent : baked
}

type RolloutConfigListener = (config: RolloutConfig) => void
const listeners = new Set<RolloutConfigListener>()

/** Each readable block as it arrives, for flags that apply mid-run; launch-time flags ignore it. */
export function onRolloutConfigReceived(listener: RolloutConfigListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const CACHE_FILE = 'rollout-flags.json'

/** Freshness window a signed feed carries, stored beside the overrides it produced. */
export type RolloutFeedMeta = {
  issuedAt: string
  expiresAt: string
}

type CachedRollout = RolloutFeedMeta & { config: RolloutConfig }

let cachedConfig: RolloutConfig | null = null
let cachedText: string | null = null
let lastRecorded: RolloutConfig | null = null
let lastIssuedAt = 0
let loading: Promise<void> | null = null
// Blocks wait only for the saved file to load, never for a save; one save runs at a time, of the newest.
let pending: RolloutPatch | null = null
let pendingMeta: RolloutFeedMeta | null = null
let unsaved: CachedRollout | null = null
let loaded = false
let saving: Promise<void> | null = null

function readRolloutMeta(value: unknown): RolloutFeedMeta | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const record = value as { issuedAt?: unknown; expiresAt?: unknown }
  if (typeof record.issuedAt !== 'string' || typeof record.expiresAt !== 'string') {
    return null
  }
  const issued = Date.parse(record.issuedAt)
  const expires = Date.parse(record.expiresAt)
  if (!Number.isFinite(issued) || !Number.isFinite(expires) || issued >= expires) {
    return null
  }
  return { issuedAt: record.issuedAt, expiresAt: record.expiresAt }
}

/** The saved flag map, validated through the same entry parser as a received block. */
function readCachedConfig(value: unknown): RolloutConfig | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  return parseRolloutConfig({
    rollout: { version: 1, flags: (value as { config?: unknown }).config }
  })
}

/** Launch-time flips read the last unexpired block; an expired override is dropped, not applied. */
export function loadCachedRolloutConfig(): Promise<void> {
  loading ??= readFile(join(getCanonicalUserDataPath(), CACHE_FILE), 'utf8').then(
    (text) => {
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        return
      }
      const meta = readRolloutMeta(parsed)
      if (!meta) {
        return
      }
      // Remember an expired issuance too, so an older payload cannot roll it back.
      lastIssuedAt = Date.parse(meta.issuedAt)
      if (Date.parse(meta.expiresAt) <= Date.now()) {
        return
      }
      const config = readCachedConfig(parsed)
      if (!config) {
        return
      }
      cachedText = text
      cachedConfig = config
      lastRecorded = config
    },
    () => {}
  )
  return loading.catch(() => {})
}

export function cachedRolloutConfig(): RolloutConfig | null {
  return cachedConfig
}

let receivedConfig: RolloutConfig | null = null

/** The newest block this process holds, received or saved, for flags that apply mid-run. */
export function latestRolloutConfig(): RolloutConfig | null {
  return receivedConfig ?? cachedConfig
}

/**
 * Saves each readable block; a failed fetch or unreadable block keeps the last one so a kill switch
 * can't lift. A payload older than the newest one seen is ignored, and an expired one changes nothing.
 */
export function recordRolloutPayload(payload: unknown, meta: RolloutFeedMeta): Promise<void> {
  let patch: RolloutPatch | null
  try {
    patch = parseRolloutPatch(payload)
  } catch (error) {
    console.warn('[rollout] could not read rollout flags', error)
    patch = null
  }
  const usable = readRolloutMeta(meta)
  const issued = usable ? Date.parse(usable.issuedAt) : Number.NaN
  const fresh = usable !== null && Date.parse(usable.expiresAt) > Date.now()
  const older =
    (loaded && issued < lastIssuedAt) ||
    (pendingMeta !== null && issued < Date.parse(pendingMeta.issuedAt))
  if (patch && fresh && !older) {
    pending = pending ? foldRolloutPatches(pending, patch) : patch
    pendingMeta = usable
    saving ??= drainRolloutSaves()
    if (loaded) {
      applyReceivedRollout()
    }
  }
  return saving ?? Promise.resolve()
}

/** Applies what arrived at once, so a kill switch never waits behind a slow save. */
function applyReceivedRollout(): void {
  if (!pending || !pendingMeta) {
    return
  }
  const issued = Date.parse(pendingMeta.issuedAt)
  // Against what this process last received, not last saved: a failed save must not lift a switch.
  if (issued < lastIssuedAt) {
    pending = null
    pendingMeta = null
    return
  }
  const config = applyRolloutPatch(pending, receivedConfig ?? lastRecorded)
  const meta = pendingMeta
  pending = null
  pendingMeta = null
  lastIssuedAt = issued
  // Held before notifying and whatever the save does, so a writer opened later starts from it.
  receivedConfig = config
  unsaved = { ...meta, config }
  queueRolloutDelivery()
}

let deliveryQueued = false

/** One queued delivery of the newest block, so a listener recording a block can't leave another stale. */
function queueRolloutDelivery(): void {
  if (deliveryQueued) {
    return
  }
  deliveryQueued = true
  queueMicrotask(() => {
    deliveryQueued = false
    const config = receivedConfig
    if (!config) {
      return
    }
    for (const listener of listeners) {
      try {
        listener(config)
      } catch (error) {
        console.warn('[rollout] a rollout flag listener failed', error)
      }
    }
  })
}

async function drainRolloutSaves(): Promise<void> {
  try {
    await loadCachedRolloutConfig()
    loaded = true
    applyReceivedRollout()
    // One write at a time, newest last, so an older write can't land after a newer block.
    while (unsaved) {
      const cached = unsaved
      unsaved = null
      await saveRolloutConfig(cached)
    }
  } finally {
    saving = null
  }
}

async function saveRolloutConfig(cached: CachedRollout): Promise<void> {
  const { issuedAt, expiresAt, config } = cached
  const text = JSON.stringify({ issuedAt, expiresAt, config })
  if (text === cachedText) {
    return
  }
  const target = join(getCanonicalUserDataPath(), CACHE_FILE)
  const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(tmp, text, 'utf8')
    await rename(tmp, target)
    cachedText = text
    cachedConfig = config
    lastRecorded = config
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {})
    // A failed save must not stop later ones (a later kill switch still has to land).
    console.warn('[rollout] could not save rollout flags', error)
  }
}

export function resetRolloutConfigForTests(): void {
  cachedConfig = null
  receivedConfig = null
  cachedText = null
  lastRecorded = null
  lastIssuedAt = 0
  loading = null
  pending = null
  pendingMeta = null
  unsaved = null
  loaded = false
  deliveryQueued = false
  saving = null
}
