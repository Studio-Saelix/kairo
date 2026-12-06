import type { MiotsuCredentialError } from './miotsu-credential-types'
import type { MiotsuObjectiveEvidenceReceipt } from './miotsu-objective-evidence-types'
import type { MiotsuObjectiveConnectionIdentity } from './miotsu-objective-filter-types'
import type { MiotsuObjectiveDocument } from './miotsu-objective-execution-types'

export type { MiotsuObjectiveClaimIntent } from './miotsu-objective-claim-intent-types'
export type {
  MiotsuObjectiveConnectionIdentity,
  MiotsuObjectiveListFilters,
  MiotsuObjectiveSelection
} from './miotsu-objective-filter-types'

export type {
  MiotsuObjectiveEvidenceCheck,
  MiotsuObjectiveEvidenceCriterion,
  MiotsuObjectiveEvidenceReceipt,
  MiotsuObjectiveEvidenceTest,
  MiotsuObjectiveMergeDisposition,
  MiotsuObjectiveRunResult
} from './miotsu-objective-evidence-types'

export type {
  MiotsuObjectiveAttemptRetirement,
  MiotsuObjectiveDocument,
  MiotsuObjectiveEvidenceFinding,
  MiotsuObjectiveExecutionAdvance,
  MiotsuObjectiveExecutionBinding,
  MiotsuObjectiveExecutionBindingResult,
  MiotsuObjectiveExecutionControl,
  MiotsuObjectiveExecutionFailure,
  MiotsuObjectiveExecutionGateState,
  MiotsuObjectiveExecutionOutcome,
  MiotsuObjectiveExecutionRefusal,
  MiotsuObjectiveExecutionSnapshot,
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveIssueGateEvaluation,
  MiotsuObjectiveIssueRef,
  MiotsuObjectiveIssueTransition,
  MiotsuObjectiveIssueGateSnapshot,
  MiotsuObjectiveNode,
  MiotsuObjectiveNodeReadiness,
  MiotsuObjectiveNodeRole,
  MiotsuObjectiveObservedEvidence,
  MiotsuObjectiveObservedReview,
  MiotsuObjectiveObservedTest,
  MiotsuObjectiveTaskDispatch
} from './miotsu-objective-execution-types'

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
  /** Delivery address inside the consumer. Absent means worktree. */
  target?: string
  /** The registered delivery the objective is addressed to. Absent means any delivery. */
  deliveryId?: string
  /** The delivery display name the server reported, when it reports one. */
  deliveryName?: string
  document: MiotsuObjectiveDocument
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
  repository: string
  baseBranch: string
  executionTarget: MiotsuObjectiveExecutionTarget
  objectiveVersion: number
  objectiveStatus: MiotsuObjectiveStatus
  claimState: MiotsuObjectiveClaimState | null
  claimVersion: number | null
  consumerId: string | null
  /** A local digest of the credential that established the claim; never the credential itself. */
  credentialFingerprint: string
  /** The durable execution owner reused across restarts; a second handle must not share it. */
  executionOwnerId: string | null
  started: boolean
  connectionState: MiotsuObjectiveRunConnectionState
  lastReportedState: MiotsuObjectiveStatusReportState | null
  lastStatusKey: string | null
  lastStatusHash: string | null
  lastStatusState: MiotsuObjectiveStatusReportState | null
  lastStatusMessage: string | null
  lastCompletionKey: string | null
  lastCompletionReceipts: string | null
  lastSuccessfulSyncAt: string | null
  lastError: string | null
  createdAt: string
  updatedAt: string
}>

export type MiotsuObjectiveStatusReportState = 'executing' | 'blocked' | 'waiting' | 'failed'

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

export type MiotsuObjectiveReleaseResult =
  | { ok: true; association: MiotsuObjectiveRunAssociation; objective: MiotsuObjectiveRecord }
  | Failure

export type MiotsuObjectiveFailResult =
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
