import { parseDiscoveryUrl } from '../saelix-connect/discovery-url'

/** Mirrors discovery's loopback exception so the settings dialog can opt a literal 127/::1 HTTP instance in. */
export function isMiotsuLoopbackHttpUrl(value: string): boolean {
  const parsed = parseDiscoveryUrl(value.trim(), { allowLoopbackHttp: true })
  return parsed.ok && parsed.url.protocol === 'http:'
}
