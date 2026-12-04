import type { MiotsuPushRegistrationRecord } from '../../../shared/miotsu/miotsu-push-types'

export function parseRegistrationRecord(value: unknown): MiotsuPushRegistrationRecord | null {
  if (!isRecord(value)) {
    return null
  }
  const deliveryId = text(value.deliveryId, 200)
  const principalId = text(value.principalId, 200)
  const displayName = text(value.displayName, 100)
  const lastSeenAt = text(value.lastSeenAt, 64)
  const lastCursor = text(value.lastCursor, 2048)
  const registeredAt = text(value.registeredAt, 64)
  if (
    deliveryId === null ||
    principalId === null ||
    displayName === null ||
    lastSeenAt === null ||
    lastCursor === null ||
    registeredAt === null ||
    !Array.isArray(value.bots) ||
    !Array.isArray(value.features)
  ) {
    return null
  }
  return {
    deliveryId,
    principalId,
    displayName,
    bots: value.bots.filter(isBot),
    features: value.features.filter((entry): entry is string => typeof entry === 'string'),
    lastSeenAt,
    lastCursor,
    registeredAt
  }
}

/** The push metadata reason, never a response body and never a token. */
export function errorReason(body: string | null): string | null {
  if (body === null) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(body)
    if (!isRecord(parsed) || !isRecord(parsed.error) || !isRecord(parsed.error.details)) {
      return null
    }
    const reason = parsed.error.details.reason
    return typeof reason === 'string' && reason.length > 0 && reason.length <= 64 ? reason : null
  } catch {
    return null
  }
}

function isBot(value: unknown): value is MiotsuPushRegistrationRecord['bots'][number] {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    value.id.length <= 200 &&
    typeof value.name === 'string' &&
    value.name.length > 0 &&
    value.name.length <= 100
  )
}

function text(value: unknown, maxLength: number): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength ? value : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
