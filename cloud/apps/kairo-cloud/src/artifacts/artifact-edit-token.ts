import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

// A fresh secret per artifact, unrelated to any deployment key: rotating TOKEN_ENCRYPTION_KEY cannot
// invalidate an outstanding token. The database stores only its hash.
export function newArtifactEditToken(): string {
  return randomBytes(32).toString('base64url')
}

export function artifactEditTokenHash(token: string): Buffer {
  return createHash('sha256').update(token).digest()
}

export function editTokenMatches(presented: string | undefined, storedHash: Buffer): boolean {
  if (!presented) {
    return false
  }
  const presentedHash = artifactEditTokenHash(presented)
  return presentedHash.length === storedHash.length && timingSafeEqual(presentedHash, storedHash)
}
