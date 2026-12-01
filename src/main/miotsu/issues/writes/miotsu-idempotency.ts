import { randomBytes } from 'node:crypto'
import type { MiotsuCredentialError } from '../../../../shared/miotsu/miotsu-credential-types'

const MIN_KEY_LENGTH = 16
const MAX_KEY_LENGTH = 255
const PRINTABLE = /^[\x20-\x7e]+$/
const KEY_BYTES = 24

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
  /** Test seam: return 0 to retry immediately. */
  wait?: (attempt: number) => Promise<void>
}>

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
    await wait(attempt)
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

async function defaultWait(attempt: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 0 : 50 * 2 ** attempt))
}
