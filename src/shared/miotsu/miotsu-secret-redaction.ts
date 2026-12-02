import { isMiotsuAttachmentRawUrl } from './miotsu-text-redaction'

const TOKEN_PATTERN = /\bsct_[A-Za-z0-9_-]{8,}\b/g
const BEARER_PATTERN = /\bBearer\s+[^\s,;]+/gi
const FIELD_SECRET_PATTERN =
  /\b(token|secret|password|api[_-]?key|authorization|client[_-]?secret)\b(\s*[:=]\s*)[^\s,;]+/gi

const SENSITIVE_KEYS = new Set([
  'token',
  'accesstoken',
  'refreshtoken',
  'authorization',
  'password',
  'secret',
  'apikey',
  'credential',
  'clientsecret'
])

const SIGNED_QUERY_KEYS = new Set([
  'signature',
  'sig',
  'x-amz-signature',
  'x-goog-signature',
  'x-amz-credential',
  'x-amz-security-token',
  'token',
  'access_token',
  'expires',
  'expiry'
])

/** Removes credential-shaped material from text Kairo stores, prints or reports. REQ-228. */
export function redactMiotsuSecretText(text: string): string {
  return redactSignedUrls(
    text
      .replace(TOKEN_PATTERN, '[redacted-token]')
      .replace(BEARER_PATTERN, 'Bearer [redacted]')
      .replace(FIELD_SECRET_PATTERN, (_match, name: string, separator: string) => {
        return `${name}${separator}[redacted]`
      })
  )
}

function redactSignedUrls(text: string): string {
  return text.replace(/https?:\/\/[^\s"'<>]+/gi, (url) =>
    isSignedMiotsuUrl(url) ? '[redacted-url]' : url
  )
}

/** A URL that carries a bearer capability rather than a public link. */
export function isSignedMiotsuUrl(value: string): boolean {
  if (isMiotsuAttachmentRawUrl(value)) {
    return true
  }
  try {
    const url = new URL(value)
    for (const key of url.searchParams.keys()) {
      if (SIGNED_QUERY_KEYS.has(key.toLowerCase())) {
        return true
      }
    }
    return false
  } catch {
    return false
  }
}

/** Redacts a CLI JSON result without changing its shape. */
export function redactMiotsuSecretsDeep(value: unknown, key?: string): unknown {
  if (key !== undefined && SENSITIVE_KEYS.has(key.toLowerCase())) {
    return '[redacted]'
  }
  if (typeof value === 'string') {
    return redactMiotsuSecretText(value)
  }
  if (Array.isArray(value)) {
    return value.map((entry) => redactMiotsuSecretsDeep(entry))
  }
  if (typeof value === 'object' && value !== null) {
    const result: Record<string, unknown> = {}
    for (const [entryKey, entry] of Object.entries(value)) {
      result[entryKey] = redactMiotsuSecretsDeep(entry, entryKey)
    }
    return result
  }
  return value
}
