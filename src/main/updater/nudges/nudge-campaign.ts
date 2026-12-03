import { createHash } from 'node:crypto'
import { net } from 'electron'
import { z } from 'zod'
import { compareVersions, isValidVersion } from '../releases/updater-fallback'
import { APPLICATION_PROMOTIONAL_CONTENT_CONFIGURED } from '../../../shared/application-external-services-policy'
import {
  KAIRO_NUDGE_FEED_SIGNATURE_URL,
  KAIRO_NUDGE_FEED_URL
} from '../../../shared/content-feeds/kairo-content-feeds'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  fetchKairoContentFeedSignature,
  fetchKairoContentFeedText
} from '../../content-feeds/fetch-kairo-content-feed'
import { verifyKairoContentFeedSignature } from '../../content-feeds/content-feed-signature'
import { MAX_FEED_FUTURE_SKEW_MS, recordRolloutPayload } from '../rollout/rollout-flags'

export type NudgeConfig = {
  id: string
  minVersion?: string
  maxVersion?: string
}

const nudgeFeedSchema = lazyZodSchema(() =>
  z
    .object({
      id: z.string().trim().min(1).max(128).optional(),
      minVersion: z.string().refine(isValidVersion).optional(),
      maxVersion: z.string().refine(isValidVersion).optional(),
      // Behaviour-changing content must say when it was issued and when it stops applying.
      issuedAt: z.iso.datetime({ offset: true }),
      expiresAt: z.iso.datetime({ offset: true }),
      rollout: z.unknown().optional()
    })
    .strict()
    .superRefine((feed, ctx) => {
      const hasRange = feed.minVersion !== undefined || feed.maxVersion !== undefined
      if (hasRange !== (feed.id !== undefined)) {
        ctx.addIssue({ code: 'custom', message: 'a nudge id and version range travel together' })
      }
      if (
        feed.minVersion !== undefined &&
        feed.maxVersion !== undefined &&
        compareVersions(feed.minVersion, feed.maxVersion) > 0
      ) {
        ctx.addIssue({ code: 'custom', message: 'minVersion is above maxVersion' })
      }
      if (feed.id === undefined && feed.rollout === undefined) {
        ctx.addIssue({ code: 'custom', message: 'the feed changes nothing' })
      }
      if (Date.parse(feed.issuedAt) >= Date.parse(feed.expiresAt)) {
        ctx.addIssue({ code: 'custom', message: 'issuedAt must be before expiresAt' })
      }
    })
)

export type ParsedNudgeFeed = {
  nudge: NudgeConfig | null
  payload: unknown
  issuedAt: string
  expiresAt: string
}

/** Strict parse shared by the fetcher and tests; an expired campaign changes nothing. */
export function parseNudgeFeed(payload: unknown, now = Date.now()): ParsedNudgeFeed | null {
  const parsed = nudgeFeedSchema.safeParse(payload)
  if (!parsed.success) {
    return null
  }
  const feed = parsed.data
  const issued = Date.parse(feed.issuedAt)
  if (Date.parse(feed.expiresAt) <= now || issued > now + MAX_FEED_FUTURE_SKEW_MS) {
    return null
  }
  return {
    nudge:
      feed.id === undefined
        ? null
        : { id: feed.id, minVersion: feed.minVersion, maxVersion: feed.maxVersion },
    payload: feed,
    issuedAt: feed.issuedAt,
    expiresAt: feed.expiresAt
  }
}

export async function fetchNudge(): Promise<NudgeConfig | null> {
  if (!APPLICATION_PROMOTIONAL_CONTENT_CONFIGURED) {
    return null
  }
  try {
    const fetchImpl = (url: string, init?: RequestInit): Promise<Response> => net.fetch(url, init)
    const [text, signature] = await Promise.all([
      fetchKairoContentFeedText(KAIRO_NUDGE_FEED_URL, { fetchImpl }),
      fetchKairoContentFeedSignature(KAIRO_NUDGE_FEED_SIGNATURE_URL, { fetchImpl })
    ])
    if (text === null || signature === null) {
      return null
    }
    // Behaviour-changing content is accepted only when signed by a committed Kairo update key.
    if (!verifyKairoContentFeedSignature({ kind: 'nudge', text, envelopeText: signature })) {
      return null
    }
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      return null
    }
    const parsed = parseNudgeFeed(json)
    if (!parsed) {
      return null
    }
    // One acceptance decision covers the nudge and its rollout, so an older replay cannot apply either.
    const accepted = await recordRolloutPayload(parsed.payload, {
      issuedAt: parsed.issuedAt,
      expiresAt: parsed.expiresAt,
      digest: createHash('sha256').update(text, 'utf8').digest('hex')
    })
    return accepted ? parsed.nudge : null
  } catch {
    return null
  }
}

export function versionMatchesRange(
  appVersion: string,
  range: { minVersion?: string; maxVersion?: string }
): boolean {
  if (range.minVersion !== undefined && compareVersions(appVersion, range.minVersion) < 0) {
    return false
  }
  if (range.maxVersion !== undefined && compareVersions(appVersion, range.maxVersion) > 0) {
    return false
  }
  return true
}

export function shouldApplyNudge(args: {
  nudge: NudgeConfig
  appVersion: string
  pendingUpdateNudgeId: string | null
  dismissedUpdateNudgeId: string | null
}): boolean {
  const { nudge, appVersion, pendingUpdateNudgeId, dismissedUpdateNudgeId } = args

  if (nudge.id === pendingUpdateNudgeId || nudge.id === dismissedUpdateNudgeId) {
    return false
  }

  return versionMatchesRange(appVersion, nudge)
}
