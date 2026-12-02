export function textIn<T extends string>(value: unknown, allowed: ReadonlySet<string>): T | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each caller passes the set of T values the field may hold.
  return typeof value === 'string' && allowed.has(value) ? (value as T) : null
}

export function identifier(value: unknown, maxLength: number): string | null {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maxLength ||
    value === '.' ||
    value === '..' ||
    !/^[A-Za-z0-9._~-]+$/.test(value)
  ) {
    return null
  }
  return value
}

export function boundedText(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) {
    return null
  }
  return value
}

export function optionalBoundedText(value: unknown, maxLength: number): string | null | undefined {
  if (value === undefined) {
    return null
  }
  return boundedText(value, maxLength) ?? undefined
}

/** An optional text field whose contract allows an empty string but not an explicit null. */
export function optionalTextAllowingEmpty(
  value: unknown,
  maxLength: number
): string | null | undefined {
  if (value === undefined) {
    return null
  }
  if (typeof value !== 'string' || value.length > maxLength) {
    return undefined
  }
  return value
}

export function timestamp(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  return Number.isNaN(Date.parse(value)) ? null : value
}

export function optionalTimestamp(value: unknown): string | null | undefined {
  if (value === undefined || value === null) {
    return null
  }
  return timestamp(value) ?? undefined
}

export function positiveInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

export function nonNegativeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

export function stringArray(value: unknown, maxLength: number, minItems: number): string[] | null {
  if (!Array.isArray(value) || value.length < minItems) {
    return null
  }
  const result: string[] = []
  for (const entry of value) {
    const text = boundedText(entry, maxLength)
    if (text === null) {
      return null
    }
    result.push(text)
  }
  return result
}

export function optionalStringArray(
  value: unknown,
  maxLength: number,
  minItems: number
): string[] | null | undefined {
  if (value === undefined) {
    return null
  }
  return stringArray(value, maxLength, minItems) ?? undefined
}

export function optionalHttpsUrl(value: unknown): string | null | undefined {
  if (value === undefined || value === null) {
    return null
  }
  if (typeof value !== 'string' || value.length === 0 || value.length > 2000) {
    return undefined
  }
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.username === '' && url.password === ''
      ? url.toString()
      : undefined
  } catch {
    return undefined
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
