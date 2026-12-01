const DISPLAY_PREFIX_CHARS = 8

/**
 * A short, non-secret label for a stored token. It never returns the whole value: a token that is
 * short enough to reveal entirely gets no prefix. REQ-035 and REQ-053.
 */
export function miotsuTokenDisplayPrefix(token: string): string | null {
  if (token.length <= DISPLAY_PREFIX_CHARS) {
    return null
  }
  return `${token.slice(0, DISPLAY_PREFIX_CHARS)}…`
}

/** Validates a persisted display prefix so a hand-edited record cannot smuggle token material. */
export function isMiotsuTokenPrefix(value: unknown): value is string {
  if (typeof value !== 'string' || !value.endsWith('…')) {
    return false
  }
  const visible = value.slice(0, -1)
  return visible.length >= 4 && visible.length <= 12 && !/[\s\p{Cc}]/u.test(visible)
}
