const GLOB_ESCAPE = /[.+^${}()|[\]\\]/g

/** An empty allowlist means no prefix restriction, never permission to escape the worktree. */
export function pathAllowedByObjective(path: string, allowedPaths: readonly string[]): boolean {
  const normalized = normalizePath(path)
  if (normalized === null) {
    return false
  }
  if (allowedPaths.length === 0) {
    return true
  }
  return allowedPaths.some((rule) => {
    const normalizedRule = normalizePath(rule)
    return normalizedRule !== null && matchesRule(normalized, normalizedRule)
  })
}

/** A path that can escape the worktree is never matched, whichever side it came from. */
function normalizePath(value: string): string | null {
  const raw = value.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
  let decoded: string
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    return null
  }
  const path = decoded.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
  if (
    path.startsWith('/') ||
    path.split('/').some((segment) => segment === '..' || segment === '.')
  ) {
    return null
  }
  return path
}

function matchesRule(path: string, rule: string): boolean {
  if (!rule.includes('*')) {
    return path === rule || path.startsWith(`${rule}/`)
  }
  const pattern = rule
    .split('**')
    .map((part) => part.replace(GLOB_ESCAPE, '\\$&').replace(/\*/g, '[^/]*'))
    .join('.*')
  return new RegExp(`^${pattern}$`).test(path)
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
