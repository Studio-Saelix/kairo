const GLOB_ESCAPE = /[.+^${}()|[\]\\]/g

/** An empty allowlist means the objective declares no path restriction. */
export function pathAllowedByObjective(path: string, allowedPaths: readonly string[]): boolean {
  if (allowedPaths.length === 0) {
    return true
  }
  const normalized = normalizePath(path)
  return allowedPaths.some((rule) => matchesRule(normalized, normalizePath(rule)))
}

function normalizePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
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
