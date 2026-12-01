import { randomBytes, randomInt } from 'node:crypto'
import type { MiotsuCredentialError } from '../../../../shared/miotsu/miotsu-credential-types'

const MIN_KEY_LENGTH = 16
const MAX_KEY_LENGTH = 255
const PRINTABLE = /^[\x20-\x7e]+$/
const KEY_BYTES = 24
const BASE_DELAY_MS = 500
const MAX_DELAY_MS = 10_000
/** `Retry-After` above five minutes is surfaced instead of hidden behind a short wait. */
export const MAX_RETRY_AFTER_SECONDS = 300

export type MiotsuWriteResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: MiotsuCredentialError }

/** A new random key for one logical create; every retry of that create reuses it. REQ-026. */
export function createMiotsuIdempotencyKey(): string {
  return randomBytes(KEY_BYTES).toString('base64url')
}

/** The 16–255 printable-character rule from `core/04-transport.md` section 2. */
export function isMiotsuIdempotencyKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= MIN_KEY_LENGTH &&
    value.length <= MAX_KEY_LENGTH &&
    PRINTABLE.test(value)
  )
}

export function requireMiotsuIdempotencyKey(value: unknown): string | MiotsuCredentialError {
  if (isMiotsuIdempotencyKey(value)) {
    return value
  }
  return {
    code: 'invalid_request',
    message:
      'This Miotsu write requires an Idempotency-Key of 16 to 255 printable characters. Kairo generates one per logical create and reuses it for retries.'
  }
}

export type MiotsuIdempotentOptions = Readonly<{
  /** The key is generated once when omitted and reused for every attempt. */
  key?: string
  attempts?: number
  /** Test seam; production waits with bounded exponential backoff and jitter. */
  wait?: (attempt: number, retryAfterSeconds?: number, delayMs?: number) => Promise<void>
}>

/**
 * The delay before the next attempt, or null when `Retry-After` exceeds the documented cap and the
 * write must surface its typed error instead of retrying.
 */
export function miotsuRetryDelayMs(attempt: number, retryAfterSeconds?: number): number | null {
  if (retryAfterSeconds !== undefined && retryAfterSeconds > MAX_RETRY_AFTER_SECONDS) {
    return null
  }
  const ceiling = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** attempt)
  const jittered = Math.floor(ceiling / 2 + randomInt(0, Math.floor(ceiling / 2) + 1))
  return Math.max(jittered, (retryAfterSeconds ?? 0) * 1000)
}

/**
 * Runs one logical create under a single key. A transient failure retries the same key, so a
 * dropped response cannot create a second resource. REQ-026 and REQ-028.
 */
export async function runMiotsuIdempotentWrite<T>(
  execute: (key: string) => Promise<MiotsuWriteResult<T>>,
  options: MiotsuIdempotentOptions = {}
): Promise<MiotsuWriteResult<T>> {
  const key = options.key ?? createMiotsuIdempotencyKey()
  const attempts = Math.max(1, options.attempts ?? 3)
  const wait = options.wait ?? defaultWait
  let last: MiotsuWriteResult<T> = { ok: false, error: invalidKeyError() }
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    last = await execute(key)
    if (last.ok || !retryableWriteError(last.error) || attempt === attempts - 1) {
      return last
    }
    const delayMs = miotsuRetryDelayMs(attempt, last.error.retryAfterSeconds)
    if (delayMs === null) {
      return last
    }
    await wait(attempt, last.error.retryAfterSeconds, delayMs)
  }
  return last
}

export function retryableWriteError(error: MiotsuCredentialError): boolean {
  if (
    error.code === 'transport' ||
    error.code === 'server_error' ||
    error.code === 'rate_limited'
  ) {
    return error.retryable === true
  }
  return error.code === 'conflict' && error.detail === 'idempotency_in_progress'
}

function invalidKeyError(): MiotsuCredentialError {
  return {
    code: 'invalid_request',
    message: 'The Miotsu idempotency key was not generated.'
  }
}

/** Bounded exponential backoff with jitter, and never shorter than `Retry-After`. REQ-025. */
async function defaultWait(
  _attempt: number,
  _retryAfterSeconds?: number,
  delayMs?: number
): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, delayMs ?? BASE_DELAY_MS))
}
