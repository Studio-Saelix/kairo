import type { MiotsuCredentialError } from './miotsu-credential-types'

/** Execution Profile v1 record states. See `profiles/execution-v1/01-identity.md`. */
export const MIOTSU_OBJECTIVE_STATUSES = [
  'available',
  'claimed',
  'executing',
  'stale',
  'completed',
  'failed',
  'cancelled'
] as const

export type MiotsuObjectiveStatus = (typeof MIOTSU_OBJECTIVE_STATUSES)[number]

export type MiotsuObjectiveIssueKind = 'code' | 'non_code'

export type MiotsuObjectiveExecutionTarget = 'interactive' | 'ci'

export type MiotsuObjectiveRequestedTarget = 'any' | MiotsuObjectiveExecutionTarget

export type MiotsuObjectiveClaimState =
  | 'claimed'
  | 'started'
  | 'stale'
  | 'released'
  | 'expired'
  | 'failed'
  | 'cancelled'
  | 'completed'
  | 'superseded'

export type MiotsuObjectiveRepository = Readonly<{
  provider?: string
  repositoryRef: string
  webUrl?: string
  baseBranch: string
  allowedPaths?: readonly string[]
  issueIds: readonly number[]
}>

export type MiotsuObjectiveRequiredWork = Readonly<{
  issueId: number
  issueKind: MiotsuObjectiveIssueKind
}>

export type MiotsuObjectiveAcceptanceCriteria = Readonly<{
  issueId: number
  criteria: readonly string[]
}>

export type MiotsuObjectiveApprovedPrerequisite = Readonly<{
  issueId: number
  approvedBy: string
  approvedAt: string
}>

export type MiotsuObjectivePolicy = Readonly<{
  repositoryScope: 'single' | 'listed'
  allowAdditionalRepositories: false
  maxConcurrentIssues: number
  maxFilesChanged: number
}>

export type MiotsuObjectiveVerification = Readonly<{
  criteria: readonly string[]
  requiredTests: readonly string[]
  requireCi: boolean
}>

export type MiotsuObjectiveMerge = Readonly<{
  authorized: boolean
  method: 'merge' | 'squash' | 'rebase'
  requiredChecks: readonly string[]
  requireReview: true
}>

export type MiotsuObjectiveConstraints = Readonly<{
  maxConcurrentWorkers: number
  workerClass: 'agent' | 'human'
  modelClass: 'economy' | 'standard' | 'frontier'
  timeoutSeconds: number
}>

export type MiotsuObjectiveClaim = Readonly<{
  claimId: string
  objectiveId: string
  revision: number
  graphVersion: string
  consumerId: string
  executionRef: string
  branch: string
  executionTarget: MiotsuObjectiveExecutionTarget
  state: MiotsuObjectiveClaimState
  active: boolean
  reason?: string
  claimedAt: string
  startedAt?: string
  lastReportAt?: string
  expiresAt: string
  releasedAt?: string
  version: number
}>

export type MiotsuObjectiveRecord = Readonly<{
  objectiveId: string
  revision: number
  principalId: string
  desiredOutcome: string
  status: MiotsuObjectiveStatus
  executionTarget: Readonly<{ requested: MiotsuObjectiveRequestedTarget }>
  document: Readonly<{ schemaVersion: 1; graphVersion: string }>
  requiredWork: readonly MiotsuObjectiveRequiredWork[]
  acceptanceCriteria: readonly MiotsuObjectiveAcceptanceCriteria[]
  approvedPrerequisites: readonly MiotsuObjectiveApprovedPrerequisite[]
  repositories: readonly MiotsuObjectiveRepository[]
  policy: MiotsuObjectivePolicy
  verification: MiotsuObjectiveVerification
  merge: MiotsuObjectiveMerge
  constraints: MiotsuObjectiveConstraints
  claims: readonly MiotsuObjectiveClaim[]
  createdAt: string
  updatedAt: string
  version: number
}>

export type MiotsuObjectivePage = Readonly<{
  items: readonly MiotsuObjectiveRecord[]
  nextCursor: string | null
}>

export type MiotsuObjectiveRunConnectionState =
  | 'connected'
  | 'unreachable'
  | 'reauth_required'
  | 'retired'

/** One objective revision's durable Kairo association, stored beside orchestration Runs. */
export type MiotsuObjectiveRunAssociation = Readonly<{
  installationId: string
  apiOrigin: string
  account: string
  objectiveId: string
  revision: number
  graphVersion: string
  principalId: string
  runId: string
  claimId: string | null
  executionRef: string
  claimKey: string
  branch: string
  executionTarget: MiotsuObjectiveExecutionTarget
  objectiveVersion: number
  objectiveStatus: MiotsuObjectiveStatus
  claimState: MiotsuObjectiveClaimState | null
  started: boolean
  connectionState: MiotsuObjectiveRunConnectionState
  lastReportedState: MiotsuObjectiveStatusReportState | null
  lastStatusKey: string | null
  lastStatusHash: string | null
  lastSuccessfulSyncAt: string | null
  lastError: string | null
  createdAt: string
  updatedAt: string
}>

export type MiotsuObjectiveStatusReportState = 'executing' | 'blocked' | 'waiting' | 'failed'

export type MiotsuObjectiveSelection = Readonly<{
  installationId?: string
  apiOrigin?: string
  account?: string
}>

export type MiotsuObjectiveListFilters = Readonly<{
  status?: MiotsuObjectiveStatus
  updatedSince?: string
  includeClosed?: boolean
  limit?: number
  cursor?: string
}>

export type MiotsuObjectiveEvidenceTest = Readonly<{
  name: string
  status: 'passed' | 'failed' | 'skipped'
  ref?: string
}>

export type MiotsuObjectiveEvidenceCriterion = Readonly<{
  criterion: string
  verified: boolean
  note?: string
}>

export type MiotsuObjectiveMergeDisposition = 'not_required' | 'not_authorized' | 'not_applicable'

/**
 * What the run actually produced for one issue. The consumer validates this against the
 * objective's authoritative mapping and criteria before it builds a receipt.
 */
export type MiotsuObjectiveRunResult = Readonly<{
  issueId: number
  identifier: string
  issueKind: MiotsuObjectiveIssueKind
  repository: string
  branch: string
  prRefs?: readonly Readonly<{ url: string; number?: number }>[]
  implementationSha?: string
  mergeSha?: string
  mergeDisposition?: MiotsuObjectiveMergeDisposition
  mergeReason?: string
  criteria: readonly MiotsuObjectiveEvidenceCriterion[]
  tests: readonly MiotsuObjectiveEvidenceTest[]
  ciRefs?: readonly string[]
  review: Readonly<{ outcome: 'approved' | 'changes_requested' | 'none'; ref?: string }>
  limitations?: readonly string[]
  completedAt: string
  outcome: 'completed' | 'failed' | 'cancelled' | 'partial'
}>

export type MiotsuObjectiveEvidenceReceipt = Readonly<{
  receiptId: string
  objectiveId: string
  claimId: string
  executionRef: string
  revision: number
  graphVersion: string
  issueRef: Readonly<{ issueId: number; identifier: string }>
  issueKind: MiotsuObjectiveIssueKind
  repository: string
  branch: string
  prRefs?: readonly Readonly<{ url: string; number?: number }>[]
  implementationSha?: string
  mergeSha?: string
  mergeDisposition?: MiotsuObjectiveMergeDisposition
  mergeReason?: string
  criteria: readonly MiotsuObjectiveEvidenceCriterion[]
  tests: readonly MiotsuObjectiveEvidenceTest[]
  ciRefs: readonly string[]
  review: Readonly<{ outcome: 'approved' | 'changes_requested' | 'none'; ref?: string }>
  limitations: readonly string[]
  completedAt: string
  outcome: MiotsuObjectiveRunResult['outcome']
}>

type Failure = Readonly<{ ok: false; error: MiotsuCredentialError }>

export type MiotsuObjectiveListResult =
  | { ok: true; page: MiotsuObjectivePage; connection: MiotsuObjectiveConnectionIdentity }
  | Failure

export type MiotsuObjectiveReadResult =
  | {
      ok: true
      objective: MiotsuObjectiveRecord
      etagVersion: number
      connection: MiotsuObjectiveConnectionIdentity
    }
  | Failure

export type MiotsuObjectiveClaimResult =
  | {
      ok: true
      association: MiotsuObjectiveRunAssociation
      objective: MiotsuObjectiveRecord
      claimId: string
      replayed: boolean
    }
  | Failure

export type MiotsuObjectiveStartResult =
  | {
      ok: true
      association: MiotsuObjectiveRunAssociation
      objective: MiotsuObjectiveRecord
      resumed: boolean
    }
  | Failure

export type MiotsuObjectiveStatusResult =
  | {
      ok: true
      association: MiotsuObjectiveRunAssociation
      objective: MiotsuObjectiveRecord
      replayed: boolean
    }
  | Failure

export type MiotsuObjectiveCompleteResult =
  | {
      ok: true
      association: MiotsuObjectiveRunAssociation
      objective: MiotsuObjectiveRecord
      receiptIds: readonly string[]
    }
  | Failure

export type MiotsuObjectiveEvidenceResult =
  | {
      ok: true
      association: MiotsuObjectiveRunAssociation
      receipt: MiotsuObjectiveEvidenceReceipt
      replayed: boolean
    }
  | Failure

export type MiotsuObjectiveCancelClaimResult =
  | { ok: true; association: MiotsuObjectiveRunAssociation; objective: MiotsuObjectiveRecord }
  | Failure

export type MiotsuObjectiveSyncResult =
  | {
      ok: true
      association: MiotsuObjectiveRunAssociation
      objective: MiotsuObjectiveRecord
      action: 'execute' | 'resume' | 'stopped'
    }
  | Failure

export type MiotsuObjectiveConnectionIdentity = Readonly<{
  installationId: string
  apiOrigin: string
  account: string
}>
