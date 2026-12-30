import { isIP } from 'node:net'

// `X-Forwarded-For` is only read when a trusted proxy is configured. With `hops = 0` the socket
// address is the only source, so a caller cannot spoof the per-IP rate-limit key.
export function clientIpFrom(
  forwardedFor: string | undefined,
  remoteAddress: string | undefined,
  hops: number
): string | null {
  if (hops > 0 && forwardedFor) {
    const parts = forwardedFor
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
    const candidate = parts.length >= hops ? parts[parts.length - hops] : undefined
    if (candidate && isIP(candidate) !== 0) {
      return candidate
    }
  }
  return remoteAddress && isIP(remoteAddress) !== 0 ? remoteAddress : null
}
