import type { Database, Queryable } from '../db/pool.js'
import { verifyPassword } from '../auth/password.js'
import { type FailureBackoff, Semaphore, SemaphoreBusyError } from '../auth/rate-limit.js'
import { openSecretText, SecretBoxError } from '../auth/secret-box.js'
import { verifyTotpStep } from '../auth/totp.js'
import type { Logger } from '../logger.js'
import {
  advanceTotpStep,
  findAccountByEmail,
  insertAuditEvent,
  type AccountRow
} from './identity-store.js'

// A real scrypt hash of a random value, so an unknown account costs one hash like a known one.
const DUMMY_PASSWORD_HASH =
  'scrypt$32768$8$1$64$LgMVakGZhNEdqd/CMOGX3w==$Ps8rCt5BOI3n3QilH85bp22f2IjH+U6OsFkxzYqNfxK2E4h20X9WtCV9TSNU2D7grdA2WyNSyMQg+iGQ7qU0RA=='

export const MAX_PASSWORD_LENGTH = 1024
export const MAX_TOTP_LENGTH = 16
export const MAX_EMAIL_LENGTH = 320

/** `retry` belongs beside the form; `stop` replaces the page. */
export type CredentialRefusal = Readonly<{
  ok: false
  reason: 'missing' | 'wrong_password' | 'wrong_code' | 'waiting' | 'unavailable'
  show: 'retry' | 'stop'
  status: number
  message: string
  retryAfterSeconds?: number
}>

export type CredentialResult = Readonly<{ ok: true; account: AccountRow }> | CredentialRefusal

export type CredentialCheck = Readonly<{
  /** `onAccepted` commits with the spent code, so a flow never keeps one without the other. */
  password: (
    input: { email: string; password: string; totp: string; ip: string | null },
    onAccepted?: (tx: Queryable, account: AccountRow) => Promise<void>
  ) => Promise<CredentialResult>
  code: (
    input: { account: AccountRow; totp: string; ip: string | null },
    onAccepted?: (tx: Queryable, account: AccountRow) => Promise<void>
  ) => Promise<CredentialResult>
}>

export function createCredentialCheck(deps: {
  db: Database
  logger: Logger
  encryptionKey: Buffer
  backoff: FailureBackoff
  trustedProxyHops: number
  now: () => number
}): CredentialCheck {
  const { db, logger, backoff, now } = deps
  const hashing = new Semaphore(2, { maxQueue: 64, timeoutMs: 5_000 })

  const backoffKeysFor = (email: string, ip: string | null): string[] => {
    const keys = [`email:${email.toLowerCase()}`]
    // With no trusted proxy, every caller shares the proxy's socket address; an IP bucket then
    // locks out unrelated users instead of isolating an attacker.
    if (deps.trustedProxyHops > 0) {
      keys.push(`ip:${ip ?? 'unknown'}`)
    }
    return keys
  }

  const waiting = (keys: readonly string[]): CredentialRefusal | null => {
    const waitMs = Math.max(...keys.map((key) => backoff.retryAfterMs(key)))
    if (waitMs <= 0) {
      return null
    }
    const seconds = Math.ceil(waitMs / 1000)
    return {
      ok: false,
      reason: 'waiting',
      show: 'retry',
      status: 429,
      message: `Too many attempts. Try again in ${seconds} second${seconds === 1 ? '' : 's'}.`,
      retryAfterSeconds: seconds
    }
  }

  const audit = async (accountId: string | null, kind: string): Promise<void> => {
    try {
      await insertAuditEvent(db, { accountId, kind })
    } catch (error) {
      logger.warn('audit write failed', {
        kind,
        error: error instanceof Error ? error.name : 'unknown'
      })
    }
  }

  const spendCode = async (
    account: AccountRow,
    totp: string,
    keys: readonly string[],
    onAccepted?: (tx: Queryable, account: AccountRow) => Promise<void>
  ): Promise<CredentialResult> => {
    const wrong = async (kind: string): Promise<CredentialRefusal> => {
      keys.forEach((key) => backoff.recordFailure(key))
      await audit(account.id, kind)
      return {
        ok: false,
        reason: 'wrong_code',
        show: 'retry',
        status: 401,
        message: 'Invalid authentication code.'
      }
    }
    let secret: string
    try {
      secret = openSecretText(deps.encryptionKey, account.totpSecret)
    } catch (caught) {
      if (!(caught instanceof SecretBoxError)) {
        throw caught
      }
      logger.error('stored TOTP secret could not be decrypted', { accountId: account.id })
      return {
        ok: false,
        reason: 'unavailable',
        show: 'stop',
        status: 500,
        message: 'Sign-in is temporarily unavailable.'
      }
    }
    const step = verifyTotpStep(secret, totp, now())
    if (step === null) {
      return wrong('totp_failed')
    }
    const accepted = await db.withTransaction(async (tx) => {
      // One transaction with the step advance: two sign-ins cannot both spend the same code step.
      if (!(await advanceTotpStep(tx, account.id, step))) {
        return false
      }
      await onAccepted?.(tx, account)
      return true
    })
    if (!accepted) {
      return wrong('totp_replayed')
    }
    keys.forEach((key) => backoff.recordSuccess(key))
    return { ok: true, account }
  }

  return {
    code: async ({ account, totp, ip }, onAccepted) => {
      const keys = backoffKeysFor(account.email, ip)
      const wait = waiting(keys)
      if (wait) {
        return wait
      }
      if (!totp || totp.length > MAX_TOTP_LENGTH) {
        return {
          ok: false,
          reason: 'missing',
          show: 'retry',
          status: 400,
          message: 'Enter the code from your authenticator app.'
        }
      }
      return spendCode(account, totp, keys, onAccepted)
    },
    password: async ({ email, password, totp, ip }, onAccepted) => {
      if (!email || !password || !totp) {
        return {
          ok: false,
          reason: 'missing',
          show: 'retry',
          status: 400,
          message: 'Email, password and code are required.'
        }
      }
      // Cap the fields before scrypt sees them; the form body itself is already size-limited.
      if (
        email.length > MAX_EMAIL_LENGTH ||
        password.length > MAX_PASSWORD_LENGTH ||
        totp.length > MAX_TOTP_LENGTH
      ) {
        return {
          ok: false,
          reason: 'missing',
          show: 'stop',
          status: 400,
          message: 'The sign-in form is not valid.'
        }
      }
      const keys = backoffKeysFor(email, ip)
      const wait = waiting(keys)
      if (wait) {
        return wait
      }
      const account = await findAccountByEmail(db, email)
      const stored = account?.passwordHash ?? DUMMY_PASSWORD_HASH
      let verified: boolean
      try {
        verified = await hashing.run(() => verifyPassword(password, stored))
      } catch (caught) {
        if (!(caught instanceof SemaphoreBusyError)) {
          throw caught
        }
        logger.warn('scrypt queue saturated', { reason: caught.message })
        return {
          ok: false,
          reason: 'unavailable',
          show: 'stop',
          status: 503,
          message: 'Sign-in is busy. Try again shortly.',
          retryAfterSeconds: 5
        }
      }
      if (!account || !verified) {
        keys.forEach((key) => backoff.recordFailure(key))
        await audit(account?.id ?? null, 'sign_in_failed')
        return {
          ok: false,
          reason: 'wrong_password',
          show: 'retry',
          status: 401,
          message: 'Invalid email or password.'
        }
      }
      if (account.disabledAt) {
        keys.forEach((key) => backoff.recordFailure(key))
        return {
          ok: false,
          reason: 'unavailable',
          show: 'stop',
          status: 403,
          message: 'This account is disabled.'
        }
      }
      return spendCode(account, totp, keys, onAccepted)
    }
  }
}
