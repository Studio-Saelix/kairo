import type { Queryable } from '../db/pool.js'
import {
  ACCESS_AUDIENCE,
  CONNECTOR_AUDIENCE,
  CONNECTOR_PURPOSE,
  JwtVerificationError,
  SESSION_PURPOSE,
  verifyJwt,
  type SigningKeys
} from './signing-keys.js'

export type BearerKind = 'session' | 'connector'

export type BearerIdentity = Readonly<{
  sub: string
  mid: string | undefined
  sessionFamilyId: string | undefined
  sessionCreatedAt: Date | undefined
}>

// The client's error vocabulary, so the desktop never has to translate a 500 (architecture.md §9).
export class BearerError extends Error {
  override name = 'BearerError'
  constructor(
    readonly status: 401 | 403,
    readonly code: 'invalid_token' | 'machine_mismatch'
  ) {
    super(code)
  }
}

export function bearerToken(authorization: string | undefined): string | null {
  if (!authorization) {
    return null
  }
  const match = /^Bearer\s+(\S+)$/i.exec(authorization.trim())
  return match?.[1] ?? null
}

// Reusable by phase 3: signature, algorithm, iss, aud, purpose and exp are checked by `verifyJwt`;
// this layer adds live account and machine state so a revoked host stops working before its JWT expires.
export async function verifyBearer(
  db: Queryable,
  keys: SigningKeys,
  authorization: string | undefined,
  kind: BearerKind,
  issuer: string,
  now: number = Date.now()
): Promise<BearerIdentity> {
  const token = bearerToken(authorization)
  if (!token) {
    throw new BearerError(401, 'invalid_token')
  }

  let verified: Awaited<ReturnType<typeof verifyJwt>>
  try {
    verified = await verifyJwt(keys, token, {
      audience: kind === 'session' ? ACCESS_AUDIENCE : CONNECTOR_AUDIENCE,
      purpose: kind === 'session' ? SESSION_PURPOSE : CONNECTOR_PURPOSE,
      issuer,
      now
    })
  } catch (error) {
    if (error instanceof JwtVerificationError) {
      throw new BearerError(401, 'invalid_token')
    }
    throw error
  }

  const account = await db.query('SELECT disabled_at FROM accounts WHERE id = $1', [verified.sub])
  const accountRow = account.rows[0]
  if (!accountRow || accountRow.disabled_at !== null) {
    throw new BearerError(401, 'invalid_token')
  }

  if (kind === 'connector') {
    if (!verified.mid) {
      throw new BearerError(401, 'invalid_token')
    }
    const machine = await db.query(
      'SELECT revoked_at FROM machines WHERE account_id = $1 AND machine_id = $2',
      [verified.sub, verified.mid]
    )
    const machineRow = machine.rows[0]
    if (!machineRow || machineRow.revoked_at !== null) {
      throw new BearerError(403, 'machine_mismatch')
    }
    return {
      sub: verified.sub,
      mid: verified.mid,
      sessionFamilyId: undefined,
      sessionCreatedAt: undefined
    }
  }

  // Access tokens are only valid while their session row is live and still names this jti.
  const session = await db.query(
    `SELECT s.family_id, s.created_at, s.revoked_at, sf.revoked_at AS family_revoked_at
       FROM sessions s
       JOIN session_families sf ON sf.id = s.family_id
      WHERE s.account_id = $1 AND s.access_jti = $2`,
    [verified.sub, verified.jti]
  )
  const sessionRow = session.rows[0]
  if (!sessionRow || sessionRow.revoked_at !== null || sessionRow.family_revoked_at !== null) {
    throw new BearerError(401, 'invalid_token')
  }

  return {
    sub: verified.sub,
    mid: verified.mid,
    sessionFamilyId: String(sessionRow.family_id),
    sessionCreatedAt: new Date(String(sessionRow.created_at))
  }
}
