import { net } from 'electron'
import { FETCH_TIMEOUT_MS } from '../releases/updater-release-readiness'

/** Returns null for any failure so callers fail closed instead of installing unverified bytes. */
export async function fetchUpdateSignature(url: string): Promise<string | null> {
  try {
    const response = await net.fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    return response.ok ? await response.text() : null
  } catch {
    return null
  }
}
