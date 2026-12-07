import type { MiotsuConnectionStatus } from './miotsu-credential-types'
import {
  MIOTSU_PUSH_CAPABILITY,
  MIOTSU_PUSH_DEFAULT_DISPLAY_NAME,
  MIOTSU_PUSH_DISPLAY_NAME_MAX_LENGTH
} from './miotsu-push-types'
import { MIOTSU_EXECUTION_PROFILE_VERSION } from './miotsu-execution-availability'
import { evaluateMiotsuCapabilities } from './miotsu-capabilities'

export const MIOTSU_PUSH_REQUIRED_SCOPES = ['objectives:read', 'objectives:claim'] as const

export type MiotsuPushBlockedReason =
  | 'credential-missing'
  | 'not-verified'
  | 'profile-missing'
  | 'profile-version-unsupported'
  | 'capability-missing'
  | 'scope-missing'

export type MiotsuPushAvailability =
  | { available: true; missingScopes: readonly string[] }
  | {
      available: false
      reason: MiotsuPushBlockedReason
      missingCapability: string | null
      missingScopes: readonly string[]
    }

/**
 * Push reuses the execution token: the manifest must advertise `objectives.push` and the token must
 * read and claim. A consumer that may claim is the one that may register. REQ-250 and REQ-251.
 */
export function resolveMiotsuPushAvailability(
  status: MiotsuConnectionStatus
): MiotsuPushAvailability {
  if (!status.credentialPresent) {
    return {
      available: false,
      reason: 'credential-missing',
      missingCapability: null,
      missingScopes: []
    }
  }
  if (status.lastVerifiedAt === null) {
    return { available: false, reason: 'not-verified', missingCapability: null, missingScopes: [] }
  }
  if (!status.executionProfilePresent) {
    return {
      available: false,
      reason: 'profile-missing',
      missingCapability: null,
      missingScopes: []
    }
  }
  if (status.executionProfileVersion !== MIOTSU_EXECUTION_PROFILE_VERSION) {
    return {
      available: false,
      reason: 'profile-version-unsupported',
      missingCapability: null,
      missingScopes: []
    }
  }
  const enabled = new Set(
    evaluateMiotsuCapabilities(status.capabilities)
      .enabled.map((capability) => capability.name)
      .filter(Boolean)
  )
  if (!enabled.has(MIOTSU_PUSH_CAPABILITY)) {
    return {
      available: false,
      reason: 'capability-missing',
      missingCapability: MIOTSU_PUSH_CAPABILITY,
      missingScopes: []
    }
  }
  const scopes = new Set(status.scopes)
  const missingScopes = MIOTSU_PUSH_REQUIRED_SCOPES.filter((scope) => !scopes.has(scope))
  if (missingScopes.length > 0) {
    return {
      available: false,
      reason: 'scope-missing',
      missingCapability: null,
      missingScopes
    }
  }
  return { available: true, missingScopes: [] }
}

const ADDRESS_SHAPED =
  /^(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/|[^@\s]+@[^@\s]+$|\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?$|[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$|\/|~|[A-Za-z]:[\\/])/u

/**
 * The registration display name: the operator's machine name when it is safe text, else a stable
 * default. A detected hostname is never used, so this cannot leak the computer's network identity.
 */
export function resolveMiotsuPushDisplayName(machineName: string | null | undefined): string {
  const trimmed = (machineName ?? '').trim().replace(/\p{Cc}/gu, ' ')
  if (trimmed.length === 0 || ADDRESS_SHAPED.test(trimmed)) {
    return MIOTSU_PUSH_DEFAULT_DISPLAY_NAME
  }
  const chars = Array.from(trimmed)
  const capped =
    chars.length > MIOTSU_PUSH_DISPLAY_NAME_MAX_LENGTH
      ? chars.slice(0, MIOTSU_PUSH_DISPLAY_NAME_MAX_LENGTH).join('').trimEnd()
      : trimmed
  return capped.length === 0 ? MIOTSU_PUSH_DEFAULT_DISPLAY_NAME : capped
}
