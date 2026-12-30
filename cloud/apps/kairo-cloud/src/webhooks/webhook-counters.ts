export const WEBHOOK_REJECTION_REASONS = [
  'app_bot_unresolved',
  'busy',
  'disabled_installation',
  'enqueue_failed',
  'invalid_payload',
  'invalid_signature',
  'lifecycle_failed',
  'lifecycle_unknown',
  'payload_too_large',
  'rate_limited',
  'suspended_installation',
  'unknown_installation',
  'unsupported_shape'
] as const

export type WebhookRejectionReason = (typeof WEBHOOK_REJECTION_REASONS)[number]
type RejectionBucket = { second: number; count: number }
const HOUR_SECONDS = 3_600

export function createWebhookCounters(now = Date.now) {
  const outcomes = new Map<string, number>()
  const buckets: (RejectionBucket | undefined)[] = Array.from({ length: HOUR_SECONDS })
  let accepted = 0
  let lastAcceptedAt: string | null = null

  const hit = (outcome: string): void => {
    outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1)
  }

  return {
    hit,
    accept(outcome: string) {
      hit(outcome)
      accepted += 1
      lastAcceptedAt = new Date(now()).toISOString()
    },
    reject(reason: WebhookRejectionReason) {
      hit(reason)
      // One bucket per second keeps the rolling window bounded even during an unsigned flood.
      const second = Math.floor(now() / 1_000)
      const index = second % HOUR_SECONDS
      const bucket = buckets[index]
      if (bucket?.second === second) {
        bucket.count += 1
      } else {
        buckets[index] = { second, count: 1 }
      }
    },
    count: (outcome: string) => outcomes.get(outcome) ?? 0,
    snapshot() {
      return Object.fromEntries(outcomes)
    },
    health() {
      const second = Math.floor(now() / 1_000)
      let rejectedLastHour = 0
      for (const bucket of buckets) {
        if (bucket && bucket.second > second - HOUR_SECONDS && bucket.second <= second) {
          rejectedLastHour += bucket.count
        }
      }
      return {
        accepted,
        rejected: Object.fromEntries(
          WEBHOOK_REJECTION_REASONS.map((reason) => [reason, outcomes.get(reason) ?? 0])
        ),
        rejectedLastHour,
        lastAcceptedAt
      }
    }
  }
}

export type WebhookCounters = ReturnType<typeof createWebhookCounters>
