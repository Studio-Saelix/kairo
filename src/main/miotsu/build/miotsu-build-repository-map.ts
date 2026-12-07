import type { MiotsuBuildRepositoryMapping } from '../../../shared/miotsu/miotsu-build-types'

/** One checked project's origin, host included. */
export type MiotsuBuildRepoOrigin = Readonly<{ host: string; path: string }>

/** A local project and the origin identity it was checked against. */
export type MiotsuBuildRepoCandidate = Readonly<{
  repoId: string
  origin: MiotsuBuildRepoOrigin | null
  local: boolean
}>

export type MiotsuBuildRepositoryResolution =
  | { ok: true; repoId: string; repositoryRef: string; origin: MiotsuBuildRepoOrigin }
  | { ok: false; code: MiotsuBuildRepositoryRefusal; reason: string }

export type MiotsuBuildRepositoryRefusal =
  | 'not-allowed'
  | 'no-host'
  | 'no-match'
  | 'ambiguous'
  | 'remote-only'
  | 'mapping-unknown'
  | 'mapping-unchecked'
  | 'mapping-mismatch'
  | 'mapping-host-mismatch'

const PROVIDER_HOSTS: Readonly<Record<string, string>> = {
  github: 'github.com',
  gitlab: 'gitlab.com',
  bitbucket: 'bitbucket.org',
  codeberg: 'codeberg.org'
}

export type ParsedMiotsuRepositoryRef = Readonly<{ host: string | null; path: string }>

/** A host and owner/name, or a bare owner/name when the forge host is not named. */
export function parseMiotsuRepositoryRef(value: string): ParsedMiotsuRepositoryRef | null {
  let text = value.trim().toLowerCase()
  if (text.length === 0) {
    return null
  }
  let host: string | null = null
  const scp = /^[^@\s/:]+@([^:\s]+):(.+)$/.exec(text)
  if (scp !== null) {
    host = scp[1] ?? null
    text = scp[2] ?? ''
  } else if (text.includes('://')) {
    try {
      const url = new URL(text)
      if (!['http:', 'https:', 'git:', 'ssh:', 'git+ssh:'].includes(url.protocol)) {
        return null
      }
      // A non-default port is part of the forge identity; a default port is not.
      const defaultPort =
        (url.protocol === 'https:' && url.port === '443') ||
        (url.protocol === 'http:' && url.port === '80') ||
        ((url.protocol === 'ssh:' || url.protocol === 'git+ssh:' || url.protocol === 'git:') &&
          url.port === '22')
      host = defaultPort || url.port === '' ? url.hostname : `${url.hostname}:${url.port}`
      text = url.pathname
    } catch {
      return null
    }
  }
  const parts = text
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.git$/i, '')
    .split('/')
    .filter(Boolean)
  if (parts.length < 2) {
    return null
  }
  if (host === null && parts.length >= 3 && parts[0]?.includes('.')) {
    host = parts.shift() ?? null
  }
  const path = parts.join('/')
  const normalizedHost = host === null ? null : normalizeHost(host)
  return {
    host: normalizedHost === null || normalizedHost.length === 0 ? null : normalizedHost,
    path
  }
}

/** Keeps a host when one is named; a bare reference stays bare. */
export function normalizeMiotsuRepositoryRef(value: string): string | null {
  const parsed = parseMiotsuRepositoryRef(value)
  if (parsed === null) {
    return null
  }
  return parsed.host === null ? parsed.path : `${parsed.host}/${parsed.path}`
}

export function repositoryRefFor(origin: MiotsuBuildRepoOrigin): string {
  return `${origin.host}/${origin.path}`
}

/**
 * Maps one objective repository to a checked local project. The origin host and path must match;
 * a mapping is only an extra name for a project that is already enabled, never a way in.
 */
export function resolveMiotsuBuildRepository(input: {
  repositoryRef: string
  provider?: string
  webUrl?: string
  allowedRepoIds: readonly string[]
  mappings: readonly MiotsuBuildRepositoryMapping[]
  candidates: readonly MiotsuBuildRepoCandidate[]
}): MiotsuBuildRepositoryResolution {
  const ref = parseMiotsuRepositoryRef(input.repositoryRef)
  if (ref === null) {
    return {
      ok: false,
      code: 'no-match',
      reason: `Miotsu sent ${input.repositoryRef}, which is not a repository path this computer can match.`
    }
  }
  const samePathMappings = input.mappings.filter((entry) => {
    const parsed = parseMiotsuRepositoryRef(entry.repositoryRef)
    return parsed !== null && parsed.path === ref.path
  })
  if (samePathMappings.length > 1) {
    return {
      ok: false,
      code: 'ambiguous',
      reason: `More than one override names ${ref.path}. Remove all but one in Settings > Integrations > Miotsu.`
    }
  }
  const mapping = samePathMappings[0]
  const expectedHost = expectedHostOf(input, ref.host)
  if (expectedHost === null) {
    return noHost(input.repositoryRef)
  }
  if (mapping !== undefined) {
    const mappingHost = parseMiotsuRepositoryRef(mapping.repositoryRef)?.host ?? null
    if (mappingHost !== null && mappingHost !== expectedHost) {
      return {
        ok: false,
        code: 'mapping-host-mismatch',
        reason: `The override for ${input.repositoryRef} names ${mappingHost}, but the objective names ${expectedHost}. An override cannot replace the objective's forge host.`
      }
    }
    if (!input.allowedRepoIds.includes(mapping.repoId)) {
      return {
        ok: false,
        code: 'mapping-unchecked',
        reason: `The override for ${input.repositoryRef} names a project that is not enabled for Miotsu builds. Enable that project, or point the override at an enabled one.`
      }
    }
    const mapped = input.candidates.find((candidate) => candidate.repoId === mapping.repoId)
    if (mapped === undefined) {
      return {
        ok: false,
        code: 'mapping-unknown',
        reason: `The saved mapping for ${input.repositoryRef} names a project that is no longer in Kairo. Update it in Settings > Integrations > Miotsu.`
      }
    }
    if (!mapped.local) {
      return {
        ok: false,
        code: 'remote-only',
        reason: `The saved mapping for ${input.repositoryRef} names a project that runs on another computer. Miotsu builds run on this computer only.`
      }
    }
    if (
      mapped.origin === null ||
      mapped.origin.host !== expectedHost ||
      mapped.origin.path !== ref.path
    ) {
      return {
        ok: false,
        code: 'mapping-mismatch',
        reason: `The origin of the project named by the override for ${input.repositoryRef} is not ${expectedHost}/${ref.path}. Kairo did not use it.`
      }
    }
    return {
      ok: true,
      repoId: mapped.repoId,
      repositoryRef: repositoryRefFor(mapped.origin),
      origin: mapped.origin
    }
  }
  if (input.allowedRepoIds.length === 0) {
    return {
      ok: false,
      code: 'not-allowed',
      reason:
        'No project is enabled for Miotsu builds on this computer. Add one in Settings > Integrations > Miotsu.'
    }
  }
  const matches = input.candidates.filter(
    (candidate) =>
      input.allowedRepoIds.includes(candidate.repoId) &&
      candidate.origin !== null &&
      candidate.origin.host === expectedHost &&
      candidate.origin.path === ref.path
  )
  if (matches.length === 0) {
    return {
      ok: false,
      code: 'no-match',
      reason: `No enabled project on this computer has origin ${expectedHost}/${ref.path}. Enable the project in Kairo, or add an override in Settings > Integrations > Miotsu.`
    }
  }
  if (matches.length > 1) {
    return {
      ok: false,
      code: 'ambiguous',
      reason: `More than one enabled project has origin ${expectedHost}/${ref.path}. Add an override for it in Settings > Integrations > Miotsu.`
    }
  }
  if (!matches[0].local || matches[0].origin === null) {
    return {
      ok: false,
      code: 'remote-only',
      reason: `${expectedHost}/${ref.path} is enabled on another computer. Miotsu builds run on the computer that received the objective.`
    }
  }
  return {
    ok: true,
    repoId: matches[0].repoId,
    repositoryRef: repositoryRefFor(matches[0].origin),
    origin: matches[0].origin
  }
}

function expectedHostOf(
  input: { provider?: string; webUrl?: string },
  refHost: string | null
): string | null {
  if (refHost !== null) {
    return refHost
  }
  const provider = input.provider?.trim().toLowerCase() ?? ''
  if (provider.length > 0) {
    const known = PROVIDER_HOSTS[provider]
    if (known !== undefined) {
      return known
    }
  }
  if (input.webUrl !== undefined) {
    try {
      return normalizeHost(new URL(input.webUrl).hostname)
    } catch {
      return null
    }
  }
  return null
}

function noHost(repositoryRef: string): MiotsuBuildRepositoryResolution {
  return {
    ok: false,
    code: 'no-host',
    reason: `The objective does not name the forge host for ${repositoryRef}. Use host/owner/name, or set the repository provider or web URL in Miotsu.`
  }
}

function normalizeHost(host: string): string {
  return host
    .trim()
    .toLowerCase()
    .replace(/^www\./, '')
}

/** A bare repository reference still has to name a known forge host at dispatch time. */
export function isKnownForgeHost(host: string): boolean {
  const normalized = normalizeHost(host.split(':')[0] ?? '')
  return Object.values(PROVIDER_HOSTS).includes(normalized)
}
