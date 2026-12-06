import type { MiotsuBuildRepositoryMapping } from '../../../shared/miotsu/miotsu-build-types'

/** A local project and the repository paths its remotes identify it by. */
export type MiotsuBuildRepoCandidate = Readonly<{
  repoId: string
  remoteIdentityRefs: readonly string[]
  local: boolean
}>

export type MiotsuBuildRepositoryResolution =
  | { ok: true; repoId: string; repositoryRef: string }
  | { ok: false; code: MiotsuBuildRepositoryRefusal; reason: string }

export type MiotsuBuildRepositoryRefusal =
  | 'not-allowed'
  | 'no-match'
  | 'ambiguous'
  | 'remote-only'
  | 'mapping-unknown'

/** owner/name, host/owner/name and a pasted remote URL all normalize to one repository path. */
export function normalizeMiotsuRepositoryRef(value: string): string | null {
  let text = value.trim().toLowerCase()
  if (text.length === 0) {
    return null
  }
  const scp = /^[^@\s/:]+@([^:\s]+):(.+)$/.exec(text)
  if (scp !== null) {
    text = scp[2] ?? ''
  } else if (text.includes('://')) {
    try {
      text = new URL(text).pathname
    } catch {
      return null
    }
  }
  const parts = text
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.git$/i, '')
    .split('/')
    .filter(Boolean)
  while (parts.length > 2 && parts[0]?.includes('.')) {
    parts.shift()
  }
  return parts.length >= 2 ? parts.join('/') : null
}

/**
 * Maps one objective repository to a local project. An explicit mapping wins, otherwise the
 * project's remote identity must match. Nothing is guessed across an ambiguity.
 */
export function resolveMiotsuBuildRepository(input: {
  repositoryRef: string
  allowedRepoIds: readonly string[]
  mappings: readonly MiotsuBuildRepositoryMapping[]
  candidates: readonly MiotsuBuildRepoCandidate[]
}): MiotsuBuildRepositoryResolution {
  const ref = normalizeMiotsuRepositoryRef(input.repositoryRef)
  if (ref === null) {
    return {
      ok: false,
      code: 'no-match',
      reason: `Miotsu sent ${input.repositoryRef}, which is not a repository path this computer can match.`
    }
  }
  const mapping = input.mappings.find(
    (entry) => normalizeMiotsuRepositoryRef(entry.repositoryRef) === ref
  )
  if (mapping !== undefined) {
    const mapped = input.candidates.find((candidate) => candidate.repoId === mapping.repoId)
    if (mapped === undefined) {
      return {
        ok: false,
        code: 'mapping-unknown',
        reason: `The saved mapping for ${ref} names a project that is no longer in Kairo. Update it in Settings > Integrations > Miotsu.`
      }
    }
    if (!mapped.local) {
      return {
        ok: false,
        code: 'remote-only',
        reason: `The saved mapping for ${ref} names a project that runs on another computer. Miotsu builds run on this computer only.`
      }
    }
    return { ok: true, repoId: mapped.repoId, repositoryRef: ref }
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
      candidate.remoteIdentityRefs.some(
        (identity) => normalizeMiotsuRepositoryRef(identity) === ref
      )
  )
  if (matches.length === 0) {
    return {
      ok: false,
      code: 'no-match',
      reason: `No enabled project on this computer has the remote ${ref}. Add the project in Kairo and enable it for Miotsu builds, or add an explicit mapping in Settings > Integrations > Miotsu.`
    }
  }
  if (matches.length > 1) {
    return {
      ok: false,
      code: 'ambiguous',
      reason: `More than one enabled project matches ${ref}. Add an explicit mapping for it in Settings > Integrations > Miotsu.`
    }
  }
  if (!matches[0].local) {
    return {
      ok: false,
      code: 'remote-only',
      reason: `${ref} is enabled on another computer. Miotsu builds run on the computer that received the objective.`
    }
  }
  return { ok: true, repoId: matches[0].repoId, repositoryRef: ref }
}
