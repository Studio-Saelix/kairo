import type { SaelixConnectManifest } from '../../../shared/saelix-connect/discovery-manifest'

const MAX_URL_LENGTH = 2000
const COMMENT_FRAGMENT = /^#comment-[A-Za-z0-9._~-]+$/
const UNRESERVED_ROUTE_VALUE = /^(?!\.\.?$)[A-Za-z0-9._~-]+$/

export type MiotsuUrlPolicy = Readonly<{
  /** When set, the parsed origin must equal it. REQ-110. */
  webOrigin?: string
  allowQuery?: boolean
  allowCommentFragment?: boolean
}>

/**
 * Parses one read-model URL with the WHATWG parser and requires `https:` with no userinfo. A value
 * that fails is ignored rather than rendered or opened. REQ-109 and REQ-110.
 */
export function normalizeMiotsuHttpsUrl(
  value: unknown,
  policy: MiotsuUrlPolicy = {}
): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_URL_LENGTH) {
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
  if (url.hash !== '') {
    if (policy.allowCommentFragment !== true || !COMMENT_FRAGMENT.test(url.hash)) {
      return null
    }
  }
  return url.toString()
}

/** A route id or project ref uses the unreserved alphabet and is never a dot segment. REQ-107. */
export function isMiotsuRouteValue(value: string): boolean {
  return UNRESERVED_ROUTE_VALUE.test(value)
}

export type MiotsuIssueUrlTemplateValues = Readonly<{
  identifier: string
  projectRef?: string | null
  projectKey?: string | null
}>

/**
 * Derives an issue browser URL from the manifest template only, never from `api.baseUrl`, a title or
 * a redirect target. Any missing variable or leftover placeholder keeps the result absent. REQ-108.
 */
export function deriveMiotsuIssueWebUrl(
  manifest: SaelixConnectManifest,
  values: MiotsuIssueUrlTemplateValues
): string | null {
  const template = manifest.identifiers?.issueUrlTemplate
  if (template === undefined) {
    return null
  }
  const projectRef = values.projectRef ?? null
  const teamRef = projectRef !== null && projectRef.includes('.') ? projectRef.split('.')[0] : ''
  const projectKey =
    values.projectKey ??
    (projectRef !== null && projectRef.includes('.')
      ? projectRef.split('.').slice(1).join('.')
      : projectRef)
  const substitutions: Record<string, string | null> = {
    '{webBaseUrl}': manifest.web.baseUrl,
    '{teamRef}': teamRef,
    '{projectKey}': projectKey,
    '{identifier}': values.identifier
  }
  let derived = template
  for (const [placeholder, value] of Object.entries(substitutions)) {
    if (!derived.includes(placeholder)) {
      continue
    }
    if (value === null || value === '') {
      return null
    }
    derived = derived.split(placeholder).join(encodeURIComponent(value))
  }
  if (derived.includes('{') || derived.includes('}')) {
    return null
  }
  return normalizeMiotsuHttpsUrl(derived, { webOrigin: manifest.web.baseUrl })
}

/** A comment URL is its issue URL plus the one allowed `#comment-<id>` fragment. REQ-105. */
export function deriveMiotsuCommentWebUrl(
  issueWebUrl: string | null,
  commentId: string
): string | null {
  if (issueWebUrl === null || !isMiotsuRouteValue(commentId)) {
    return null
  }
  try {
    const url = new URL(issueWebUrl)
    url.hash = `comment-${commentId}`
    return normalizeMiotsuHttpsUrl(url.toString(), { allowCommentFragment: true })
  } catch {
    return null
  }
}
