/**
 * Parsing and merging for the rollout block carried by `nudge.json`. A flag falls back to its
 * baked value when the block is absent, invalid, or out of the entry's version range.
 */
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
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
export type RolloutPatch = Partial<Record<RolloutFlagName, RolloutFlagEntry | 'keep'>>

export function parseRolloutPatch(payload: unknown): RolloutPatch | null {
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

export function applyRolloutPatch(
  patch: RolloutPatch,
  previous: RolloutConfig | null
): RolloutConfig {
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
export function foldRolloutPatches(older: RolloutPatch, newer: RolloutPatch): RolloutPatch {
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
