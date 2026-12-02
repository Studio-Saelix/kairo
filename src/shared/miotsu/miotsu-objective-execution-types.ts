import type {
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
  previewedAt?: string
  nodes: readonly MiotsuObjectiveNode[]
  targets: readonly number[]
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

/** One issue-level record: the mapping from a Miotsu issue to its orchestration Task and gate. */
export type MiotsuObjectiveIssueBinding = Readonly<{
  installationId: string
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
  attempts: number
  lastError: string | null
  createdAt: string
  updatedAt: string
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
  /** The verified run result. A worker's unverified claim never reaches this field. */
  result?: MiotsuObjectiveRunResult
  mergeSha?: string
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
  paused: boolean
  cancelled: boolean
}>
