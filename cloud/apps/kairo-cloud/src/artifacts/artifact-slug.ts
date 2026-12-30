import { randomBytes } from 'node:crypto'

// 26 base32 characters = 130 bits; the database CHECK enforces the same shape.
export const ARTIFACT_SLUG_PATTERN = /^[a-z2-7]{26}$/
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567'

// A byte masked to 5 bits is uniform over the 32 symbols, so every slug is uniform over 2^130.
export function newArtifactSlug(): string {
  const bytes = randomBytes(26)
  let slug = ''
  for (const byte of bytes) {
    slug += ALPHABET[byte & 31]
  }
  return slug
}

export function isArtifactSlug(value: string): boolean {
  return ARTIFACT_SLUG_PATTERN.test(value)
}
