/**
 * Durable acceptance state for the signed nudge feed: one freshness decision for the nudge and its
 * rollout, a watermark that survives restarts, and an expiry that leaves a live app.
 */
import { readRolloutState, writeRolloutState, type RolloutStateFile } from './rollout-flag-cache'
import {
  applyRolloutPatch,
  foldRolloutPatches,
  parseRolloutConfig,
  parseRolloutPatch,
  type RolloutConfig,
  type RolloutPatch
} from './rollout-flag-parse'

type RolloutConfigListener = (config: RolloutConfig) => void
const listeners = new Set<RolloutConfigListener>()

/** Each readable block as it arrives, for flags that apply mid-run; launch-time flags ignore it. */
export function onRolloutConfigReceived(listener: RolloutConfigListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Freshness window a signed feed carries, stored beside the overrides it produced. */
export type RolloutFeedMeta = { issuedAt: string; expiresAt: string; digest: string }

/** A future-dated feed is accepted only inside this clock skew. */
export const MAX_FEED_FUTURE_SKEW_MS = 5 * 60_000

let cachedConfig: RolloutConfig | null = null
let cachedMeta: RolloutFeedMeta | null = null
let cachedText: string | null = null
let lastRecorded: RolloutConfig | null = null
let lastIssuedAt = 0
let lastIssuedAtText = ''
let lastDigest = ''
let loading: Promise<void> | null = null
// Blocks wait only for the saved file to load, never for a save; one save runs at a time, of the newest.
let pending: RolloutPatch | null = null
let pendingMeta: RolloutFeedMeta | null = null
let unsaved: RolloutStateFile | null = null
let saving: Promise<void> | null = null
let expiryTimer: ReturnType<typeof setTimeout> | null = null
let receivedConfig: RolloutConfig | null = null
let receivedExpiresAt = 0

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function readRolloutMeta(value: unknown): RolloutFeedMeta | null {
  if (!isRecord(value)) {
    return null
  }
  const { issuedAt, expiresAt, digest } = value
  if (typeof issuedAt !== 'string' || typeof expiresAt !== 'string' || typeof digest !== 'string') {
    return null
  }
  const issued = Date.parse(issuedAt)
  const expires = Date.parse(expiresAt)
  if (!Number.isFinite(issued) || !Number.isFinite(expires) || issued >= expires) {
    return null
  }
  return { issuedAt, expiresAt, digest }
}

function watermark(): { issuedAt: string; digest: string } | null {
  return lastIssuedAtText && lastDigest ? { issuedAt: lastIssuedAtText, digest: lastDigest } : null
}

function currentOverride(): RolloutStateFile['override'] {
  return cachedConfig && cachedMeta ? { ...cachedMeta, config: cachedConfig } : null
}

// Node clamps a setTimeout above 24.8 days to 1 ms, so long expiries re-arm in bounded steps.
const MAX_EXPIRY_TIMER_MS = 24 * 60 * 60_000

function scheduleExpiry(expiresAt: number): void {
  if (expiryTimer) {
    clearTimeout(expiryTimer)
  }
  const remaining = expiresAt - Date.now()
  if (remaining <= 0) {
    expireActiveRollout()
    return
  }
  expiryTimer = setTimeout(
    () => {
      expiryTimer = null
      if (expiresAt <= Date.now()) {
        expireActiveRollout()
      } else {
        scheduleExpiry(expiresAt)
      }
    },
    Math.min(remaining + 1, MAX_EXPIRY_TIMER_MS)
  )
  expiryTimer.unref?.()
}

/** Drops an expired override and tells running consumers to fall back to the baked value. */
function expireActiveRollout(): void {
  if (expiryTimer) {
    clearTimeout(expiryTimer)
    expiryTimer = null
  }
  if (!receivedConfig && !cachedConfig) {
    return
  }
  receivedConfig = {}
  receivedExpiresAt = 0
  cachedConfig = null
  cachedMeta = null
  lastRecorded = null
  unsaved = { watermark: watermark(), override: null }
  saving ??= drainRolloutSaves()
  queueRolloutDelivery()
}

/** Launch-time flips read the last unexpired block; an expired override is dropped, not applied. */
export function loadCachedRolloutConfig(): Promise<void> {
  loading ??= (async () => {
    const file = await readRolloutState()
    if (!file) {
      return
    }
    cachedText = file.text
    const mark = file.state.watermark
    if (mark && Number.isFinite(Date.parse(mark.issuedAt))) {
      lastIssuedAt = Date.parse(mark.issuedAt)
      lastIssuedAtText = mark.issuedAt
      lastDigest = mark.digest
    }
    const override = file.state.override
    if (!override) {
      return
    }
    const overrideIssued = Date.parse(override.issuedAt)
    if (overrideIssued > lastIssuedAt) {
      lastIssuedAt = overrideIssued
      lastIssuedAtText = override.issuedAt
      lastDigest = override.digest
    }
    const expires = Date.parse(override.expiresAt)
    if (expires <= Date.now()) {
      return
    }
    const config = parseRolloutConfig({ rollout: { version: 1, flags: override.config } })
    if (!config) {
      return
    }
    cachedConfig = config
    cachedMeta = {
      issuedAt: override.issuedAt,
      expiresAt: override.expiresAt,
      digest: override.digest
    }
    lastRecorded = config
    scheduleExpiry(expires)
  })()
  return loading.catch(() => {})
}

export function cachedRolloutConfig(): RolloutConfig | null {
  if (cachedConfig && cachedMeta && Date.parse(cachedMeta.expiresAt) <= Date.now()) {
    expireActiveRollout()
    return null
  }
  return cachedConfig
}

/** The newest block this process holds, received or saved, for flags that apply mid-run. */
export function latestRolloutConfig(): RolloutConfig | null {
  if (receivedConfig && receivedExpiresAt > 0 && receivedExpiresAt <= Date.now()) {
    expireActiveRollout()
    return receivedConfig
  }
  if (
    !receivedConfig &&
    cachedConfig &&
    cachedMeta &&
    Date.parse(cachedMeta.expiresAt) <= Date.now()
  ) {
    expireActiveRollout()
    return null
  }
  return receivedConfig ?? cachedConfig
}

/**
 * One acceptance decision for the whole signed feed. A future-dated, expired, older, or
 * equal-issuance-different-bytes feed is refused, so a nudge and its rollout cannot disagree.
 */
export async function recordRolloutPayload(
  payload: unknown,
  meta: RolloutFeedMeta
): Promise<boolean> {
  const usable = readRolloutMeta(meta)
  if (!usable) {
    return false
  }
  const now = Date.now()
  const issued = Date.parse(usable.issuedAt)
  if (issued > now + MAX_FEED_FUTURE_SKEW_MS || Date.parse(usable.expiresAt) <= now) {
    return false
  }
  await loadCachedRolloutConfig()
  if (issued < lastIssuedAt) {
    return false
  }
  if (issued === lastIssuedAt) {
    return usable.digest === lastDigest
  }
  const hasRollout = isRecord(payload) && 'rollout' in payload
  let patch: RolloutPatch | null = null
  if (hasRollout) {
    try {
      patch = parseRolloutPatch(payload)
    } catch (error) {
      console.warn('[rollout] could not read rollout flags', error)
    }
    if (!patch) {
      return false
    }
  }
  lastIssuedAt = issued
  lastIssuedAtText = usable.issuedAt
  lastDigest = usable.digest
  if (hasRollout) {
    if (!patch) {
      return false
    }
    pending = pending ? foldRolloutPatches(pending, patch) : patch
    pendingMeta = usable
    saving ??= drainRolloutSaves()
    // Apply before awaiting the save, so a kill switch never waits behind a slow disk.
    applyReceivedRollout()
    await saving
  } else {
    unsaved = { watermark: watermark(), override: currentOverride() }
    saving ??= drainRolloutSaves()
    await saving
  }
  return true
}

/** Applies what arrived at once, so a kill switch never waits behind a slow save. */
function applyReceivedRollout(): void {
  const patch = pending
  const meta = pendingMeta
  if (!patch || !meta) {
    return
  }
  const config = applyRolloutPatch(patch, receivedConfig ?? lastRecorded)
  pending = null
  pendingMeta = null
  lastIssuedAt = Date.parse(meta.issuedAt)
  lastIssuedAtText = meta.issuedAt
  lastDigest = meta.digest
  // Held before notifying and whatever the save does, so a writer opened later starts from it.
  receivedConfig = config
  receivedExpiresAt = Date.parse(meta.expiresAt)
  cachedConfig = config
  cachedMeta = meta
  lastRecorded = config
  unsaved = { watermark: watermark(), override: { ...meta, config } }
  scheduleExpiry(receivedExpiresAt)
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
    applyReceivedRollout()
    // One write at a time, newest last, so an older write can't land after a newer block.
    while (unsaved) {
      const state = unsaved
      unsaved = null
      const text = JSON.stringify(state)
      if (text === cachedText) {
        continue
      }
      try {
        cachedText = await writeRolloutState(state)
      } catch (error) {
        // A failed save must not stop later ones (a later kill switch still has to land).
        console.warn('[rollout] could not save rollout flags', error)
      }
    }
  } finally {
    saving = null
  }
}

export function resetRolloutConfigForTests(): void {
  cachedConfig = null
  cachedMeta = null
  receivedConfig = null
  cachedText = null
  lastRecorded = null
  lastIssuedAt = 0
  lastIssuedAtText = ''
  lastDigest = ''
  loading = null
  pending = null
  pendingMeta = null
  unsaved = null
  deliveryQueued = false
  saving = null
  if (expiryTimer) {
    clearTimeout(expiryTimer)
    expiryTimer = null
  }
  receivedExpiresAt = 0
}
