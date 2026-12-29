import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const DIGITS = 6
export const TOTP_STEP_SECONDS = 30
// ±1 step tolerates a clock a few seconds off without widening the guessing window much.
export const TOTP_WINDOW_STEPS = 1

export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20))
}

export function base32Encode(buffer: Buffer): string {
  let bits = 0
  let value = 0
  let output = ''
  for (const byte of buffer) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31]
  }
  return output
}

export function base32Decode(encoded: string): Buffer | null {
  const clean = encoded.trim().replaceAll(' ', '').replaceAll('=', '').toUpperCase()
  if (clean.length === 0) {
    return null
  }
  let bits = 0
  let value = 0
  const bytes: number[] = []
  for (const character of clean) {
    const index = BASE32_ALPHABET.indexOf(character)
    if (index === -1) {
      return null
    }
    value = (value << 5) | index
    bits += 5
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return Buffer.from(bytes)
}

function hotp(secret: Buffer, counter: number): string {
  const message = Buffer.alloc(8)
  message.writeBigUInt64BE(BigInt(counter))
  const digest = createHmac('sha1', secret).update(message).digest()
  const offset = digest.at(-1)! & 0x0f
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff)
  return String(binary % 10 ** DIGITS).padStart(DIGITS, '0')
}

// Exported for tests and the operator CLI's `totp` helper, never for a request path.
export function totpAt(secretBase32: string, epochMs: number): string | null {
  const secret = base32Decode(secretBase32)
  if (!secret) {
    return null
  }
  return hotp(secret, Math.floor(epochMs / 1000 / TOTP_STEP_SECONDS))
}

// Returns the matched step so the caller can refuse a code whose step was already accepted.
export function verifyTotpStep(secretBase32: string, code: string, epochMs: number): number | null {
  if (!/^\d{6}$/.test(code)) {
    return null
  }
  const secret = base32Decode(secretBase32)
  if (!secret) {
    return null
  }
  const step = Math.floor(epochMs / 1000 / TOTP_STEP_SECONDS)
  let matched: number | null = null
  for (let delta = -TOTP_WINDOW_STEPS; delta <= TOTP_WINDOW_STEPS; delta += 1) {
    const counter = step + delta
    if (counter < 0) {
      continue
    }
    const expected = Buffer.from(hotp(secret, counter))
    // Compare every candidate so the timing does not reveal which step matched.
    if (timingSafeEqual(expected, Buffer.from(code)) && matched === null) {
      matched = counter
    }
  }
  return matched
}

export function verifyTotp(secretBase32: string, code: string, epochMs: number): boolean {
  return verifyTotpStep(secretBase32, code, epochMs) !== null
}

export function totpUri(secretBase32: string, accountEmail: string): string {
  const label = encodeURIComponent(`Kairo:${accountEmail}`)
  return `otpauth://totp/${label}?secret=${secretBase32}&issuer=Kairo&algorithm=SHA1&digits=${DIGITS}&period=${TOTP_STEP_SECONDS}`
}
