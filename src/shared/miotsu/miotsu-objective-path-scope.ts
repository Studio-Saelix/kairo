export function matchesRepositoryGlob(pattern: string, filePath: string): boolean {
  const normalizedPattern = normalizeRepositoryPath(pattern, { allowGlob: true })
  const normalizedPath = normalizeRepositoryPath(filePath, { allowGlob: false })
  if (normalizedPattern === null || normalizedPath === null) {
    return false
  }
  return matchSegments(normalizedPattern.split('/'), normalizedPath.split('/'), 0, 0)
}

/** `*` matches within one segment and `**` matches any number of segments; case-sensitive. */
function matchSegments(
  pattern: readonly string[],
  path: readonly string[],
  patternIndex: number,
  pathIndex: number
): boolean {
  if (patternIndex === pattern.length) {
    return pathIndex === path.length
  }
  const segment = pattern[patternIndex]
  if (segment === '**') {
    if (matchSegments(pattern, path, patternIndex + 1, pathIndex)) {
      return true
    }
    return pathIndex < path.length && matchSegments(pattern, path, patternIndex, pathIndex + 1)
  }
  if (pathIndex >= path.length) {
    return false
  }
  return (
    matchOneSegment(segment, path[pathIndex]) &&
    matchSegments(pattern, path, patternIndex + 1, pathIndex + 1)
  )
}

function matchOneSegment(pattern: string, value: string): boolean {
  let expression = '^'
  for (const character of pattern) {
    if (character === '*') {
      expression += '.*'
    } else if (character === '?') {
      expression += '.'
    } else {
      expression += character.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
    }
  }
  expression += '$'
  return new RegExp(expression).test(value)
}

export type NormalizeOptions = Readonly<{ allowGlob: boolean }>

export function normalizeRepositoryPath(value: string, options: NormalizeOptions): string | null {
  if (value.length === 0 || value.length > 500) {
    return null
  }
  // REQ-236: normalize backslashes, collapse repeated separators and remove a leading ./.
  const slash = value.replace(/\\/g, '/')
  if (slash.startsWith('/') || slash.startsWith('//') || /^[A-Za-z]:\//.test(slash)) {
    return null
  }
  const segments = slash.split('/')
  const normalized: string[] = []
  for (const segment of segments) {
    if (segment === '' || segment === '.') {
      continue
    }
    if (segment === '..' || /^[A-Za-z]:$/.test(segment)) {
      return null
    }
    if (!options.allowGlob && (segment.includes('*') || segment.includes('?'))) {
      return null
    }
    normalized.push(segment)
  }
  return normalized.length === 0 ? null : normalized.join('/')
}
