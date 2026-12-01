import { promisify } from 'node:util'
import { brotliDecompress, gunzip, inflate } from 'node:zlib'
import type { MiotsuCredentialError } from '../../../shared/miotsu/miotsu-credential-types'
import {
  FetchResponseBodyTooLargeError,
  readFetchResponseBytesWithinLimit
} from '../../../shared/network/fetch-response-body'
import { assertJsonTextStructureWithinLimits } from '../../../shared/json-stream/json-text-structure-limit'

const gunzipAsync = promisify(gunzip)
const inflateAsync = promisify(inflate)
const brotliDecompressAsync = promisify(brotliDecompress)
const GZIP_MAGIC = [0x1f, 0x8b] as const
const MAX_STRUCTURAL_TOKENS = Number.MAX_SAFE_INTEGER

/** Decoded-body caps from `core/04-transport.md` section 3. REQ-023. */
export type MiotsuResponseLimits = Readonly<{
  maxBytes: number
  maxJsonDepth: number
  maxArrayLength: number
}>

export const MIOTSU_READ_RESPONSE_LIMITS: MiotsuResponseLimits = {
  maxBytes: 16 * 1024 * 1024,
  maxJsonDepth: 32,
  maxArrayLength: 10_000
}

export type MiotsuJsonBodyResult =
  | { ok: true; json: unknown }
  | { ok: false; error: MiotsuCredentialError }

/**
 * Reads one API response inside the decoded-byte, JSON depth and array caps. A gzip, deflate or
 * brotli body is bounded after decompression, so a small compressed body cannot expand past the cap.
 */
export async function readMiotsuJsonBody(
  response: Response,
  limits: MiotsuResponseLimits
): Promise<MiotsuJsonBodyResult> {
  let raw: Uint8Array
  try {
    raw = await readFetchResponseBytesWithinLimit(response, limits.maxBytes)
  } catch (error) {
    return capFailure(error, limits)
  }
  let decoded: Uint8Array
  try {
    decoded = await decompressWithinCap(
      raw,
      response.headers.get('content-encoding'),
      limits.maxBytes
    )
  } catch {
    return {
      ok: false,
      error: invalidResponse(
        `The Miotsu API response exceeded the ${formatBytes(limits.maxBytes)} decoded size cap after decompression.`
      )
    }
  }
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(decoded)
  } catch {
    return { ok: false, error: invalidResponse('The Miotsu API did not return valid UTF-8 JSON.') }
  }
  try {
    assertJsonTextStructureWithinLimits(text, {
      structuralTokens: MAX_STRUCTURAL_TOKENS,
      nestingDepth: limits.maxJsonDepth
    })
  } catch {
    return {
      ok: false,
      error: invalidResponse(
        `The Miotsu API response nests JSON deeper than ${limits.maxJsonDepth} levels.`
      )
    }
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return { ok: false, error: invalidResponse('The Miotsu API did not return valid JSON.') }
  }
  if (containsOversizedArray(json, limits.maxArrayLength, limits.maxJsonDepth)) {
    return {
      ok: false,
      error: invalidResponse(
        `The Miotsu API response has an array longer than ${limits.maxArrayLength} elements.`
      )
    }
  }
  return { ok: true, json }
}

async function decompressWithinCap(
  bytes: Uint8Array,
  contentEncoding: string | null,
  maxBytes: number
): Promise<Uint8Array> {
  const encoding = (contentEncoding ?? '').split(',')[0]?.trim().toLowerCase() ?? ''
  if (encoding === '' || encoding === 'identity') {
    return bytes
  }
  if (encoding === 'gzip' || encoding === 'x-gzip') {
    // Node's fetch decompresses a network body but keeps the header; the magic bytes say which.
    return isGzip(bytes)
      ? new Uint8Array(await gunzipAsync(bytes, { maxOutputLength: maxBytes }))
      : bytes
  }
  if (encoding === 'deflate') {
    return new Uint8Array(await inflateAsync(bytes, { maxOutputLength: maxBytes }))
  }
  if (encoding === 'br') {
    return new Uint8Array(await brotliDecompressAsync(bytes, { maxOutputLength: maxBytes }))
  }
  return bytes
}

function isGzip(bytes: Uint8Array): boolean {
  return bytes[0] === GZIP_MAGIC[0] && bytes[1] === GZIP_MAGIC[1]
}

function capFailure(error: unknown, limits: MiotsuResponseLimits): MiotsuJsonBodyResult {
  if (error instanceof FetchResponseBodyTooLargeError) {
    return {
      ok: false,
      error: invalidResponse(
        `The Miotsu API response exceeded the ${formatBytes(limits.maxBytes)} decoded size cap.`
      )
    }
  }
  return {
    ok: false,
    error: invalidResponse('The Miotsu API response could not be read.')
  }
}

function containsOversizedArray(value: unknown, maxArrayLength: number, maxDepth: number): boolean {
  const pending: { value: unknown; depth: number }[] = [{ value, depth: 0 }]
  while (pending.length > 0) {
    const current = pending.pop()!
    if (current.depth > maxDepth) {
      return true
    }
    if (typeof current.value !== 'object' || current.value === null) {
      continue
    }
    if (Array.isArray(current.value)) {
      if (current.value.length > maxArrayLength) {
        return true
      }
    }
    for (const child of Object.values(current.value)) {
      pending.push({ value: child, depth: current.depth + 1 })
    }
  }
  return false
}

function invalidResponse(message: string): MiotsuCredentialError {
  return { code: 'invalid_response', message }
}

function formatBytes(bytes: number): string {
  return `${bytes / (1024 * 1024)} MiB`
}
