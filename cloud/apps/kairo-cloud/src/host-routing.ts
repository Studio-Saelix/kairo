import type { Context } from 'hono'

const DEFAULT_PORTS = new Set(['80', '443'])

/**
 * Lowercased `hostname[:port]` with a default web port dropped, or null when unparsable.
 * Comparing keys instead of raw headers keeps `Host: example.test:443` and
 * `https://example.test` the same origin.
 */
export function hostKey(value: string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null
  }
  const raw = value.trim().toLowerCase().replace(/\.$/, '')
  if (raw.length === 0) {
    return null
  }
  try {
    const url = new URL(raw.includes('://') ? raw : `http://${raw}`)
    const port = DEFAULT_PORTS.has(url.port) ? '' : url.port
    return `${url.hostname}${port.length > 0 ? `:${port}` : ''}`
  } catch {
    return null
  }
}

/**
 * The host the request was addressed to. `X-Forwarded-Host` is trusted only when a proxy hop is
 * configured, and then only the hop the deployment vouches for, mirroring `clientIpFrom`.
 * A request with no usable host is a miss, never an "allow".
 */
export function requestHostKey(c: Context, trustedProxyHops: number): string | null {
  if (trustedProxyHops > 0) {
    const forwarded = c.req.header('x-forwarded-host')
    if (forwarded !== undefined) {
      const hops = forwarded
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part.length > 0)
      const candidate =
        hops.length >= trustedProxyHops ? hops[hops.length - trustedProxyHops] : undefined
      const key = hostKey(candidate)
      if (key !== null) {
        return key
      }
    }
  }
  return hostKey(c.req.header('host'))
}
