/**
 * Server-side kill switches and percent cohorts, carried by the update-campaign payload Kairo
 * polls (`nudge.json`). Older builds ignore the block. A flag falls back to its baked value when
 * the block is absent, invalid, or out of the entry's version range.
 */
import { createHash } from 'node:crypto'
import { compareVersions, isValidVersion } from '../releases/updater-fallback'
import { bakedRolloutFlag, type RolloutConfig, type RolloutFlagName } from './rollout-flag-parse'

export {
  ROLLOUT_FLAG_NAMES,
  bakedRolloutFlag,
  parseRolloutConfig,
  type RolloutConfig,
  type RolloutFlagEntry,
  type RolloutFlagName
} from './rollout-flag-parse'
export {
  MAX_FEED_FUTURE_SKEW_MS,
  cachedRolloutConfig,
  latestRolloutConfig,
  loadCachedRolloutConfig,
  onRolloutConfigReceived,
  recordRolloutPayload,
  resetRolloutConfigForTests,
  type RolloutFeedMeta
} from './rollout-flag-state'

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
