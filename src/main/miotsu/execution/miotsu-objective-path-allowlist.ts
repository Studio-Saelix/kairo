import { matchesRepositoryGlob } from '../../../shared/miotsu/miotsu-objective-path-scope'

/** An empty allowlist means no prefix restriction, never permission to escape the worktree. */
export function pathAllowedByObjective(path: string, allowedPaths: readonly string[]): boolean {
  const normalized = safeGitPath(path)
  if (normalized === null) {
    return false
  }
  if (allowedPaths.length === 0) {
    return true
  }
  return allowedPaths.some((rule) => matchesRepositoryGlob(rule, normalized))
}

/** Raw Git path for matching; decoding is used only to reject traversal, never to match. */
function safeGitPath(value: string): string | null {
  const raw = value.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
  if (
    raw.startsWith('/') ||
    raw.split('/').some((segment) => segment === '..' || segment === '.')
  ) {
    return null
  }
  let decoded: string
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    return null
  }
  if (
    decoded.startsWith('/') ||
    decoded.split('/').some((segment) => segment === '..' || segment === '.')
  ) {
    return null
  }
  return raw
}

/** The refusal for one observed head, or null when its diff stays inside the objective. */
export function objectiveDiffViolation(
  changedFiles: readonly string[],
  allowedPaths: readonly string[],
  maxFilesChanged: number
): string | null {
  if (changedFiles.length > maxFilesChanged) {
    return `files_limit: the pull request changes ${changedFiles.length} files; the objective allows ${maxFilesChanged}.`
  }
  const outside = changedFiles.filter((file) => !pathAllowedByObjective(file, allowedPaths))
  return outside.length === 0
    ? null
    : `path_not_allowed: ${outside.slice(0, 5).join(', ')} ${outside.length === 1 ? 'is' : 'are'} outside the objective's allowed paths.`
}
