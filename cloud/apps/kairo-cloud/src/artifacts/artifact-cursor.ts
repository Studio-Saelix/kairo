import { isUuid } from './artifact-ids.js'

// Keyset cursor over (created_at DESC, id DESC): base64url of {"c","i"}, opaque to the client.
// `createdAt` is Postgres' microsecond timestamp text, so the comparison is exact.
export type ArtifactCursor = Readonly<{ createdAtKey: string; id: string }>

const MAX_CURSOR_LENGTH = 2048
const BASE64URL = /^[A-Za-z0-9_-]+$/
const TIMESTAMP =
  /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}(?::?\d{2})?)?$/

export function encodeArtifactCursor(row: ArtifactCursor): string {
  return Buffer.from(JSON.stringify({ c: row.createdAtKey, i: row.id }), 'utf8').toString(
    'base64url'
  )
}

export function decodeArtifactCursor(value: string): ArtifactCursor | null {
  if (value.length > MAX_CURSOR_LENGTH || !BASE64URL.test(value)) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null
  }
  const { c, i } = parsed as { c?: unknown; i?: unknown }
  if (typeof c !== 'string' || typeof i !== 'string') {
    return null
  }
  if (!isUuid(i) || !TIMESTAMP.test(c)) {
    return null
  }
  return { createdAtKey: c, id: i }
}
