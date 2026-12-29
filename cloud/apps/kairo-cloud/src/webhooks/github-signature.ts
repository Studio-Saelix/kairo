import { createHmac, timingSafeEqual } from 'node:crypto'

// GitHub sends `sha256=<64 hex>`; anything else is refused before the body is parsed.
const SIGNATURE = /^sha256=([0-9a-f]{64})$/i

export function verifyGitHubSignature(
  secret: string,
  raw: Buffer,
  header: string | undefined
): boolean {
  if (header === undefined) {
    return false
  }
  const match = SIGNATURE.exec(header)
  if (match === null) {
    return false
  }
  const expected = createHmac('sha256', secret).update(raw).digest()
  const given = Buffer.from(match[1] as string, 'hex')
  return given.length === expected.length && timingSafeEqual(given, expected)
}
