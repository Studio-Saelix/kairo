import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

// The database stores only a hash. The token itself is derived from the deployment secret and the
// artifact id, so a same-key create replay can return the same token without keeping plaintext.
export function artifactEditToken(secret: Buffer, artifactId: string): string {
  return createHmac('sha256', secret).update(`artifact-edit:${artifactId}`).digest('base64url')
}

export function artifactEditTokenHash(token: string): Buffer {
  return createHash('sha256').update(token).digest()
}

export function editTokenMatches(presented: string | undefined, storedHash: Buffer): boolean {
  if (!presented) return false
  const presentedHash = artifactEditTokenHash(presented)
  return presentedHash.length === storedHash.length && timingSafeEqual(presentedHash, storedHash)
}
