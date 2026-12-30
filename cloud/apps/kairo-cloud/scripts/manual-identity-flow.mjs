#!/usr/bin/env node
// End-to-end identity smoke run against a live kairo-cloud: sign-in page -> code -> session ->
// refresh -> connector-token with a freshly generated Ed25519 host key. Prints no secrets.
//
//   KAIRO_FLOW_EMAIL=... KAIRO_FLOW_PASSWORD=... KAIRO_FLOW_TOTP=... \
//     node scripts/manual-identity-flow.mjs
//
// The base URL defaults to http://127.0.0.1:8080.
import { createHash, createHmac, generateKeyPairSync, randomBytes, sign } from 'node:crypto'

const baseUrl = (process.env.KAIRO_FLOW_BASE_URL ?? 'http://127.0.0.1:8080').replace(/\/$/, '')
const email = process.env.KAIRO_FLOW_EMAIL
const password = process.env.KAIRO_FLOW_PASSWORD
const totpSecret = process.env.KAIRO_FLOW_TOTP
if (!email || !password || !totpSecret) {
  console.error('KAIRO_FLOW_EMAIL, KAIRO_FLOW_PASSWORD and KAIRO_FLOW_TOTP are required')
  process.exit(2)
}

const base32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
function totp(secretText, epochMs = Date.now()) {
  let bits = 0
  let value = 0
  const bytes = []
  for (const character of secretText.replaceAll('=', '').replaceAll(' ', '').toUpperCase()) {
    const index = base32.indexOf(character)
    if (index === -1) {
      throw new Error('invalid base32 TOTP secret')
    }
    value = (value << 5) | index
    bits += 5
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  const counter = Math.floor(epochMs / 1000 / 30)
  const message = Buffer.alloc(8)
  message.writeBigUInt64BE(BigInt(counter))
  const digest = createHmac('sha1', Buffer.from(bytes)).update(message).digest()
  const offset = digest.at(-1) & 0x0f
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff)
  return String(binary % 1_000_000).padStart(6, '0')
}

function decodeEntities(value) {
  return value
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
}

function readForm(page) {
  const fields = new URLSearchParams()
  for (const match of page.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)) {
    fields.set(decodeEntities(match[1]), decodeEntities(match[2]))
  }
  return fields
}

function requireOk(response, body, step) {
  if (!response.ok) {
    throw new Error(`${step} failed: HTTP ${response.status} ${JSON.stringify(body)}`)
  }
  return body
}

const verifier = randomBytes(32).toString('base64url')
const challenge = createHash('sha256').update(verifier).digest('base64url')
const nonce = randomBytes(32).toString('base64url')
const state = randomBytes(32).toString('base64url')
const redirectUri = 'http://127.0.0.1:49152/auth/callback'
const localProfileId = 'manual-flow-profile'

const authorize = new URL(`${baseUrl}/v1/desktop/auth/authorize`)
authorize.search = new URLSearchParams({
  client_id: 'orca-desktop',
  response_type: 'code',
  redirect_uri: redirectUri,
  scope: 'openid profile email offline_access',
  nonce,
  state,
  code_challenge: challenge,
  code_challenge_method: 'S256',
  local_profile_id: localProfileId
}).toString()

const pageResponse = await fetch(authorize)
const page = await pageResponse.text()
requireOk(pageResponse, page, 'authorize page')
if (/<script/i.test(page)) {
  throw new Error('sign-in page contains a script')
}
const form = readForm(page)
if (!form.get('csrf')) {
  throw new Error('sign-in page has no CSRF field')
}
form.set('email', email)
form.set('password', password)
form.set('totp', totp(totpSecret))
form.set('decision', 'approve')

const approval = await fetch(`${baseUrl}/v1/desktop/auth/authorize`, {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: form.toString(),
  redirect: 'manual'
})
if (approval.status !== 302) {
  throw new Error(`approval failed: HTTP ${approval.status} ${await approval.text()}`)
}
const callback = new URL(approval.headers.get('location') ?? '')
if (callback.origin !== 'http://127.0.0.1:49152') {
  throw new Error('unexpected callback origin')
}
const code = callback.searchParams.get('code')
if (!code) {
  throw new Error(`no authorization code: ${callback.searchParams.get('error')}`)
}

async function postJson(path, body, token) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {})
    },
    body: JSON.stringify(body)
  })
  return { response, body: await response.json() }
}

const session = await postJson('/v1/desktop/auth/session', {
  code,
  codeVerifier: verifier,
  nonce,
  redirectUri,
  state,
  localProfileId
})
requireOk(session.response, session.body, 'session')
if (session.response.headers.get('cache-control') !== 'no-store') {
  throw new Error('session response is cacheable')
}

const refreshed = await postJson('/v1/desktop/auth/refresh', {
  refreshToken: session.body.refreshToken
})
requireOk(refreshed.response, refreshed.body, 'refresh')
if (refreshed.body.refreshToken === session.body.refreshToken) {
  throw new Error('refresh token did not rotate')
}
if (refreshed.body.cloud.userId !== session.body.cloud.userId) {
  throw new Error('cloud.userId changed across refresh')
}

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const publicX = publicKey.export({ format: 'jwk' }).x
const machineId = `manual-${randomBytes(4).toString('hex')}`
const signedAt = Date.now()
const proofNonce = randomBytes(16).toString('base64url')
const proofMessage = [
  'orca-connector-host-proof/v1',
  refreshed.body.cloud.userId,
  machineId,
  publicX,
  String(signedAt),
  proofNonce,
  'mint'
].join('\n')
const proof = {
  publicKey: publicX,
  signedAt,
  nonce: proofNonce,
  signature: sign(null, Buffer.from(proofMessage), privateKey).toString('base64url')
}

const minted = await postJson(
  '/v1/desktop/auth/connector-token',
  { machineId, hostKey: proof },
  refreshed.body.accessToken
)
requireOk(minted.response, minted.body, 'connector-token')
if (minted.body.wakeToken !== undefined) {
  throw new Error('unexpected wakeToken')
}

const payload = JSON.parse(
  Buffer.from(minted.body.connectorToken.split('.')[1], 'base64url').toString('utf8')
)
if (payload.sub !== refreshed.body.cloud.userId) {
  throw new Error('connector sub != cloud.userId')
}
if (payload.mid !== machineId) {
  throw new Error('connector mid != machineId')
}
if (payload.aud !== 'kairo-connector' || payload.purpose !== 'connector') {
  throw new Error('connector token claims are wrong')
}

console.log(
  JSON.stringify(
    {
      authorizePage: 'ok (CSP, no script, approval form)',
      authorizationCode: 'issued and consumed',
      session: { userId: session.body.cloud.userId, expiresAt: session.body.expiresAt },
      refresh: { rotated: true, expiresAt: refreshed.body.expiresAt },
      connectorToken: {
        minted: true,
        audience: payload.aud,
        purpose: payload.purpose,
        subMatchesUserId: true,
        mid: payload.mid,
        expiresAt: minted.body.expiresAt
      }
    },
    null,
    2
  )
)
