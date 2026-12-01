import { isMiotsuRouteSegment } from '../../../shared/miotsu/miotsu-identity'
import { redactMiotsuAttachmentUrls } from '../../../shared/miotsu/miotsu-text-redaction'

export function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

export function display(value: unknown): string | null {
  return typeof value === 'string' ? redactMiotsuAttachmentUrls(value) : null
}

export function nullableText(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

export function routeText(value: unknown): string | null {
  return isMiotsuRouteSegment(value) ? value : null
}

export function idText(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) {
    return value
  }
  if (typeof value === 'number' && Number.isSafeInteger(value)) {
    return String(value)
  }
  return null
}

export function stringArray(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    return []
  }
  return value.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
}

export function readAuthor(value: unknown): Readonly<{ id: string; name: string }> | null {
  if (!isRecord(value)) {
    return null
  }
  const id = text(value.id)
  const name = display(value.name)
  return id === null || name === null ? null : { id, name }
}

export function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function teamRefOf(projectRef: string | null): string | undefined {
  if (projectRef === null || !projectRef.includes('.')) {
    return undefined
  }
  return projectRef.split('.')[0] || undefined
}
