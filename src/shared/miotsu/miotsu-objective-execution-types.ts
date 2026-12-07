import type {
  MiotsuObjectiveEvidenceCheck,
  MiotsuObjectiveEvidenceCriterion,
  MiotsuObjectiveMergeDisposition,
  MiotsuObjectiveRunResult
} from './miotsu-objective-evidence-types'
import type { MiotsuObjectiveIssueKind } from './miotsu-objective-types'

export type MiotsuObjectiveNodeReadiness =
  | 'completed'
  | 'canceled'
  | 'ready'
  | 'blocked'
  | 'executing'
  | 'invalid'

export type MiotsuObjectiveNodeRole = 'target' | 'prerequisite'

/** One issue reference in the compiled objective document. */
export type MiotsuObjectiveIssueRef = Readonly<{
  issueId: number
  identifier: string
  number: number
}>

/** One compiled objective graph node, mirrored from the profile document. */
export type MiotsuObjectiveNode = Readonly<{
  issueId: number
  identifier: string
  number: number
  title: string
  projectKey: string
  stateType: 'backlog' | 'unstarted' | 'started' | 'completed' | 'canceled' | 'unknown'
  statusName: string
  role: MiotsuObjectiveNodeRole
  readiness: MiotsuObjectiveNodeReadiness
  dependsOn: readonly number[]
  duplicateOf?: number
  invalidReason?: string
}>

export type MiotsuObjectiveDocument = Readonly<{
  schemaVersion: 1
  graphVersion: string
  previewedAt: string
  source: Readonly<{ projectKey: string; actorId: string }>
  nodes: readonly MiotsuObjectiveNode[]
  targets: readonly MiotsuObjectiveIssueRef[]
  layers: readonly (readonly number[])[]
  ready: readonly number[]
  blocked: readonly Readonly<{ issueId: number; blockedBy: readonly number[] }>[]
  completed: readonly number[]
  canceled: readonly number[]
  invalid: readonly Readonly<{ issueId: number; reason: string }>[]
  context: readonly Readonly<{ issueId: number; link: 'relates' | 'duplicates' | 'child' }>[]
  warnings: readonly Readonly<{ code: string; message: string }>[]
  errors: readonly Readonly<{ code: string; message: string }>[]
}>

export type MiotsuObjectiveExecutionGateState = 'pending' | 'passed' | 'failed'

/** A deferred or failed attempt retirement, kept so the scheduler retires it once the branch is free. */
export type MiotsuObjectiveAttemptRetirement = Readonly<{
  state: 'pending' | 'failed'
  pullRequest: Readonly<{ number: number; url: string }> | null
  reason: string
  error: string | null
  attempts: number
}>

export type MiotsuObjectiveEvidenceFinding = Readonly<{
  id: string
  severity: 'blocking' | 'non_blocking'
  status: 'open' | 'resolved'
  summary: string
  /** An explicit principal acceptance, with a reason, is the only way an open blocking finding passes. */
  acceptedBy?: string
  acceptedReason?: string
}>

export type MiotsuObjectiveObservedReview = Readonly<{
  verdict: 'approve' | 'approved-with-findings-resolved' | 'changes_requested' | 'none'
  ref?: string
  reviewer?: string
  /** True only when the reviewer recorded a machine-readable findings array; prose cannot approve. */
  findingsRecorded: boolean
  findings: readonly MiotsuObjectiveEvidenceFinding[]
}>

export type MiotsuObjectiveObservedTest = Readonly<{
  command: string
  status: 'passed' | 'failed' | 'skipped'
  exitCode?: number
  outputRef?: string
  /** Bounded local output; it is persisted with the evidence and never copied into a receipt. */
  output?: string
  headSha?: string
}>

/** Facts Kairo observed for one issue; a worker's own success message never populates this. */
export type MiotsuObjectiveObservedEvidence = Readonly<{
  observedAt: string
  issue: Readonly<{
    present: boolean
    identifier?: string
    state?: 'open' | 'completed' | 'canceled' | 'unknown'
  }>
  repository: Readonly<{
    state: 'clean' | 'dirty' | 'unavailable'
    baseBranch: string
    baseSha?: string
    headSha?: string
  }>
  implementation?: Readonly<{
    branch: string
    headSha: string
    changedFiles: readonly string[]
    prRefs: readonly Readonly<{
      url: string
      number?: number
      headSha?: string
      state?: 'open' | 'merged' | 'closed' | 'draft' | 'unknown'
    }>[]
  }>
  checks: readonly MiotsuObjectiveEvidenceCheck[]
  tests: readonly MiotsuObjectiveObservedTest[]
  review: MiotsuObjectiveObservedReview
  merge?: Readonly<{
    mergeSha: string
    targetBranch: string
    method: 'merge' | 'squash' | 'rebase'
    mergedAt: string
  }>
  criteria: readonly MiotsuObjectiveEvidenceCriterion[]
  limitations: readonly string[]
}>

/** One issue-level record: the mapping from a Miotsu issue to its orchestration Task and gate. */
export type MiotsuObjectiveIssueBinding = Readonly<{
  installationId: string
  apiOrigin: string
  account: string
  objectiveId: string
  revision: number
  issueId: number
  issueKind: MiotsuObjectiveIssueKind
  runId: string
  taskId: string
  repository: string
  baseBranch: string
  allowedPaths: readonly string[]
  dependsOn: readonly number[]
  gateState: MiotsuObjectiveExecutionGateState
  /** Work that cannot proceed without an external authorization decision; dependents stay blocked. */
  paused: boolean
  /** The orchestration Dispatch that started this Task; a restart resumes it instead of starting again. */
  dispatchId: string | null
  attempts: number
  /** Review Tasks created for this implementation attempt; the ordinal never repeats. */
  reviewAttempts: number
  /** Consecutive unusable review reports in the current cycle; reaching the bound pauses the issue. */
  reviewFailures: number
  /** The pinned base commit the worker's attempt started from, recorded when its branch was refreshed. */
  baseSha: string | null
  /** Set when the single automatic merge-conflict recovery ran; a second conflict is reported instead. */
  conflictRecoveryAt: string | null
  /** A failed attempt whose pull request and branch still need retiring before another issue starts. */
  retirement: MiotsuObjectiveAttemptRetirement | null
  /** The Planning transition recorded when this issue's own gate passed; a missing one is reconciled later. */
  transition: MiotsuObjectiveIssueTransition | null
  lastError: string | null
  createdAt: string
  updatedAt: string
}>

export type MiotsuObjectiveExecutionOutcome =
  | 'running'
  | 'blocked'
  | 'completed'
  | 'failed'
  | 'cancelled'

/** One Planning Profile issue transition recorded when completion is accepted. */
export type MiotsuObjectiveIssueTransition = Readonly<{
  issueId: number
  identifier?: string
  fromStateId?: string
  toStateId: string
  stateId: string
  stateName?: string
  transitionedAt: string
}>

export type MiotsuObjectiveExecutionControl = Readonly<{
  installationId: string
  objectiveId: string
  revision: number
  paused: boolean
  cancelled: boolean
  pauseReason: string | null
  cancelReason: string | null
  lastActionKey: string | null
  /** Immutable digest of the authorized scope at bind time; a change is a wider objective. */
  authorizedScope: string | null
  outcome: MiotsuObjectiveExecutionOutcome
  outcomeReason: string | null
  completedAt: string | null
  /** Issue transitions recorded after Miotsu accepted completion. */
  issueTransitions: readonly MiotsuObjectiveIssueTransition[]
  createdAt: string
  updatedAt: string
}>

export type MiotsuObjectiveExecutionSnapshot = Readonly<{
  association: Readonly<{
    installationId: string
    objectiveId: string
    revision: number
    graphVersion: string
    runId: string
  }>
  control: MiotsuObjectiveExecutionControl
  bindings: readonly MiotsuObjectiveIssueBinding[]
}>

/** Facts the gate observes independently of the worker's own report. */
export type MiotsuObjectiveIssueGateSnapshot = Readonly<{
  issuePresent: boolean
  issueIdentifier?: string
  repositoryState: 'clean' | 'dirty' | 'unavailable'
  headSha?: string
  /** The observed evidence is the only input a receipt may be built from. */
  evidence?: MiotsuObjectiveObservedEvidence
  mergeSha?: string
  observationError?: string
  /** A named refusal such as `implementation_incomplete`, never a generic probe failure. */
  observationCode?: string
}>

export type MiotsuObjectiveIssueGateEvaluation =
  | {
      ok: true
      result: MiotsuObjectiveRunResult
      mergeDisposition: MiotsuObjectiveMergeDisposition
      mergeReason?: string
      mergeSha?: string
      pauseForMerge: boolean
    }
  | { ok: false; code: string; message: string }

export type MiotsuObjectiveTaskDispatch = Readonly<{
  runId: string
  taskId: string
  issueId: number
  issueKind: MiotsuObjectiveIssueKind
  repository: string
  baseBranch: string
  branch: string
  allowedPaths: readonly string[]
  maxFilesChanged: number
  timeoutSeconds: number
  workerClass: 'agent' | 'human'
  modelClass: 'economy' | 'standard' | 'frontier'
  maxConcurrentWorkers: number
  /** Review work reads a pinned commit and never edits the implementation. */
  role?: 'implementation' | 'review'
  reviewOfTaskId?: string
  reviewHeadSha?: string
  reviewAttempt?: number
}>

export type MiotsuObjectiveExecutionRefusal =
  | 'objective_document_invalid'
  | 'objective_graph_cycle'
  | 'objective_issue_unmapped'
  | 'objective_prerequisite_missing'
  | 'objective_dependency_missing'
  | 'execution_controls_cancelled'
  | 'execution_not_started'
  | 'execution_lease_conflict'
  | 'objective_scope_expanded'
  | 'unsupported_capability'

export type MiotsuObjectiveExecutionFailure = Readonly<{
  ok: false
  code: MiotsuObjectiveExecutionRefusal
  message: string
}>

export type MiotsuObjectiveExecutionBinding = Readonly<{
  ok: true
  snapshot: MiotsuObjectiveExecutionSnapshot
  adopted: boolean
}>

export type MiotsuObjectiveExecutionBindingResult =
  | MiotsuObjectiveExecutionBinding
  | MiotsuObjectiveExecutionFailure

export type MiotsuObjectiveExecutionAdvance = Readonly<{
  ok: true
  dispatched: readonly MiotsuObjectiveTaskDispatch[]
  passedIssues: readonly number[]
  failedIssues: readonly number[]
  pausedIssues: readonly number[]
  paused: boolean
  cancelled: boolean
  objectiveCompleted: boolean
  completionPending: boolean
  outcome: MiotsuObjectiveExecutionOutcome
  /** A local launch refusal, surfaced so the caller records Blocked and the revision is not failed. */
  dispatchFailure: string | null
}>
