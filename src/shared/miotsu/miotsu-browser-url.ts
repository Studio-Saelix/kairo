import type { SaelixConnectManifest } from '../saelix-connect/discovery-manifest'

export const MIOTSU_URL_MAX_LENGTH = 2000
const COMMENT_FRAGMENT = /^#comment-[A-Za-z0-9._~-]+$/

export type MiotsuUrlPolicy = Readonly<{
  /** When set, the parsed origin must equal it. REQ-110. */
  webOrigin?: string
  allowQuery?: boolean
  allowCommentFragment?: boolean
  /** Pull-request URLs are untrusted data but may carry any fragment. */
  allowFragment?: boolean
}>

/**
 * Parses one read-model URL with the WHATWG parser and requires `https:` with no userinfo. A value
 * that fails is ignored rather than rendered or opened. REQ-109 and REQ-110.
 */
export function normalizeMiotsuHttpsUrl(
  value: unknown,
  policy: MiotsuUrlPolicy = {}
): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > MIOTSU_URL_MAX_LENGTH) {
    return null
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'https:') {
    return null
  }
  if (url.username !== '' || url.password !== '') {
    return null
  }
  if (policy.webOrigin !== undefined && url.origin !== policy.webOrigin) {
    return null
  }
  if (policy.allowQuery !== true && url.search !== '') {
    return null
  }
  if (url.hash !== '' && policy.allowFragment !== true) {
    if (policy.allowCommentFragment !== true || !COMMENT_FRAGMENT.test(url.hash)) {
      return null
    }
  }
  return url.toString()
}

const TOKEN_SETTINGS_PATH = '/settings/integrations/tokens'

/**
 * The only external link the card opens. It is built from the manifest web base, so it cannot carry
 * a token, and it is parsed again as HTTPS on the manifest web origin before it is returned.
 * REQ-053 and REQ-109.
 */
export function buildMiotsuTokenSettingsUrl(input: {
  webBaseUrl: string
  webOrigin: string
}): string | null {
  const normalized = normalizeMiotsuHttpsUrl(input.webBaseUrl, { webOrigin: input.webOrigin })
  if (normalized === null) {
    return null
  }
  const url = new URL(normalized)
  const basePath = url.pathname.replace(/\/+$/, '')
  url.pathname = `${basePath}${TOKEN_SETTINGS_PATH}`
  url.search = ''
  url.hash = ''
  return normalizeMiotsuHttpsUrl(url.toString(), { webOrigin: input.webOrigin })
}

export type MiotsuBrowserUrlTarget =
  | { kind: 'project'; projectKey: string; teamRef?: string }
  | { kind: 'issue'; projectKey: string; teamRef?: string; identifier: string }
  | {
      kind: 'comment'
      projectKey: string
      teamRef?: string
      identifier: string
      commentId: string
    }

export type MiotsuBrowserUrlResult =
  | { ok: true; url: string; source: 'server' | 'template'; ignoredServerUrl: boolean }
  | { ok: false; reason: string }

/**
 * A server `webUrl` is display-only: it is ignored unless it is HTTPS on the manifest web origin.
 * A missing or untrusted URL is derived from the identifiers templates. REQ-108 and REQ-110.
 */
export function resolveMiotsuBrowserUrl(input: {
  manifest: SaelixConnectManifest
  target: MiotsuBrowserUrlTarget
  serverWebUrl?: string
}): MiotsuBrowserUrlResult {
  const webBase = parseWebBase(input.manifest.web.baseUrl)
  if (webBase === null) {
    return { ok: false, reason: 'web.baseUrl is not a usable HTTPS base' }
  }
  const serverUrl =
    input.serverWebUrl === undefined
      ? null
      : trustedServerWebUrl(input.serverWebUrl, webBase, input.target)
  if (serverUrl !== null) {
    return { ok: true, url: serverUrl.toString(), source: 'server', ignoredServerUrl: false }
  }
  const ignoredServerUrl = input.serverWebUrl !== undefined
  const identifiers = input.manifest.identifiers
  if (identifiers === undefined) {
    return {
      ok: false,
      reason: ignoredServerUrl
        ? 'server webUrl ignored and no identifiers template exists'
        : 'no identifiers template exists'
    }
  }
  const template =
    input.target.kind === 'project' ? identifiers.projectUrlTemplate : identifiers.issueUrlTemplate
  const derived = replaceTemplate(template, input.target, input.manifest.web.baseUrl)
  if (!derived.ok) {
    return derived
  }
  const resolved = parseDerivedUrl(derived.url, webBase, input.target)
  if (!resolved.ok) {
    return resolved
  }
  return { ok: true, url: resolved.url, source: 'template', ignoredServerUrl }
}

function parseWebBase(value: string): URL | null {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') {
      return null
    }
    return url
  } catch {
    return null
  }
}

function trustedServerWebUrl(
  value: string,
  webBase: URL,
  target: MiotsuBrowserUrlTarget
): URL | null {
  const normalized = normalizeMiotsuHttpsUrl(value, {
    webOrigin: webBase.origin,
    ...(target.kind === 'comment' ? { allowCommentFragment: true } : {})
  })
  if (normalized === null) {
    return null
  }
  const url = new URL(normalized)
  if (target.kind === 'comment') {
    const expected = `#comment-${target.commentId}`
    if (url.hash !== '' && url.hash !== expected) {
      return null
    }
  }
  return url
}

function replaceTemplate(
  template: string,
  target: MiotsuBrowserUrlTarget,
  webBaseUrl: string
): { ok: true; url: string } | { ok: false; reason: string } {
  const placeholders = template.match(/\{[^}]+\}/g) ?? []
  for (const placeholder of placeholders) {
    if (
      placeholder !== '{webBaseUrl}' &&
      placeholder !== '{teamRef}' &&
      placeholder !== '{projectKey}' &&
      placeholder !== '{identifier}'
    ) {
      return { ok: false, reason: `template uses an unknown placeholder ${placeholder}` }
    }
  }
  if (template.includes('{teamRef}') && target.teamRef === undefined) {
    return { ok: false, reason: 'template needs a teamRef the identity does not have' }
  }
  if (
    (target.kind === 'issue' || target.kind === 'comment') &&
    !template.includes('{identifier}')
  ) {
    return { ok: false, reason: 'issue template does not name {identifier}' }
  }
  let result = template
    .replaceAll('{webBaseUrl}', webBaseUrl.replace(/\/$/, ''))
    .replaceAll('{projectKey}', encodeURIComponent(target.projectKey))
  if (target.teamRef !== undefined) {
    result = result.replaceAll('{teamRef}', encodeURIComponent(target.teamRef))
  }
  if (target.kind === 'issue' || target.kind === 'comment') {
    result = result.replaceAll('{identifier}', encodeURIComponent(target.identifier))
  }
  if (/\{[^}]+\}/.test(result)) {
    return { ok: false, reason: 'template has an unresolved placeholder' }
  }
  return { ok: true, url: result }
}

function parseDerivedUrl(
  value: string,
  webBase: URL,
  target: MiotsuBrowserUrlTarget
): { ok: true; url: string } | { ok: false; reason: string } {
  const normalized = normalizeMiotsuHttpsUrl(value, {
    webOrigin: webBase.origin,
    ...(target.kind === 'comment' ? { allowCommentFragment: true } : {})
  })
  if (normalized === null) {
    return { ok: false, reason: 'derived URL is not HTTPS on the web origin' }
  }
  const url = new URL(normalized)
  if (!pathStaysUnder(url.pathname, webBase.pathname)) {
    return { ok: false, reason: 'derived URL leaves the web base path' }
  }
  if (target.kind === 'comment') {
    url.hash = `comment-${target.commentId}`
  } else if (url.hash !== '') {
    return { ok: false, reason: 'derived URL carries a fragment' }
  }
  return { ok: true, url: url.toString() }
}

function pathStaysUnder(pathname: string, basePathname: string): boolean {
  const base = basePathname === '/' ? '' : basePathname.replace(/\/$/, '')
  return base === '' || pathname === base || pathname.startsWith(`${base}/`)
}
