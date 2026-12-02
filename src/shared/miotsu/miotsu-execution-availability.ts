import type { MiotsuConnectionStatus } from './miotsu-credential-types'
import { evaluateMiotsuCapabilities } from './miotsu-capabilities'

/** Execution Profile v1 capability names. `02-capabilities.md` section 1. */
export const MIOTSU_EXECUTION_DELEGATE_CAPABILITY = 'objectives.delegate'
export const MIOTSU_EXECUTION_CLAIM_CAPABILITY = 'objectives.claim'
export const MIOTSU_EXECUTION_EVIDENCE_CAPABILITY = 'evidence.report'

export const MIOTSU_EXECUTION_PROFILE_ID = 'execution'
export const MIOTSU_EXECUTION_PROFILE_VERSION = '1'

/** Execution scopes. `02-capabilities.md` section 3. */
export const MIOTSU_EXECUTION_SCOPES = [
  'objectives:read',
  'objectives:claim',
  'objectives:status',
  'objectives:cancel',
  'evidence:write'
] as const

export type MiotsuExecutionLevel = 3 | 4

export type MiotsuExecutionBlockedReason =
  | 'credential-missing'
  | 'not-verified'
  | 'profile-missing'
  | 'profile-version-unsupported'
  | 'capability-missing'

export type MiotsuExecutionAvailability =
  | {
      available: true
      level: MiotsuExecutionLevel
      profileVersion: '1'
      read: boolean
      claim: boolean
      status: boolean
      complete: boolean
      evidence: boolean
      missingScopes: readonly string[]
    }
  | {
      available: false
      reason: MiotsuExecutionBlockedReason
      /** The first advertised capability the consumer needs but the instance does not offer. */
      missingCapability: string | null
      level: MiotsuExecutionLevel | null
      missingScopes: readonly string[]
    }

type StatusSlice = Pick<
  MiotsuConnectionStatus,
  | 'scopes'
  | 'capabilities'
  | 'credentialPresent'
  | 'lastVerifiedAt'
  | 'executionProfilePresent'
  | 'executionProfileVersion'
>

/**
 * Delegation is enabled only by the advertised execution profile plus every capability the
 * operation needs. It is never inferred from the profile descriptor or its version.
 * `profiles/execution-v1/02-capabilities.md` sections 4-5 and REQ-206/REQ-210.
 */
export function resolveMiotsuExecutionAvailability(
  status: StatusSlice
): MiotsuExecutionAvailability {
  const missingScopes: string[] = []
  if (!status.credentialPresent) {
    return {
      available: false,
      reason: 'credential-missing',
      missingCapability: null,
      level: null,
      missingScopes
    }
  }
  if (status.lastVerifiedAt === null) {
    return {
      available: false,
      reason: 'not-verified',
      missingCapability: null,
      level: null,
      missingScopes
    }
  }
  if (!status.executionProfilePresent) {
    return {
      available: false,
      reason: 'profile-missing',
      missingCapability: null,
      level: null,
      missingScopes
    }
  }
  if (status.executionProfileVersion !== MIOTSU_EXECUTION_PROFILE_VERSION) {
    return {
      available: false,
      reason: 'profile-version-unsupported',
      missingCapability: null,
      level: null,
      missingScopes
    }
  }
  const enabled = new Set(
    evaluateMiotsuCapabilities(status.capabilities)
      .enabled.map((entry) => entry.name)
      .filter(Boolean)
  )
  const missingCapability = [
    MIOTSU_EXECUTION_DELEGATE_CAPABILITY,
    MIOTSU_EXECUTION_CLAIM_CAPABILITY
  ].find((name) => !enabled.has(name))
  if (missingCapability !== undefined) {
    return {
      available: false,
      reason: 'capability-missing',
      missingCapability,
      level: null,
      missingScopes
    }
  }
  const scopes = new Set(status.scopes)
  for (const scope of MIOTSU_EXECUTION_SCOPES) {
    if (!scopes.has(scope)) {
      missingScopes.push(scope)
    }
  }
  const evidence = enabled.has(MIOTSU_EXECUTION_EVIDENCE_CAPABILITY)
  return {
    available: true,
    level: evidence ? 4 : 3,
    profileVersion: '1',
    read: scopes.has('objectives:read'),
    claim: scopes.has('objectives:claim'),
    status: scopes.has('objectives:status'),
    complete: evidence && scopes.has('objectives:status') && scopes.has('evidence:write'),
    evidence: evidence && scopes.has('evidence:write'),
    missingScopes
  }
}
