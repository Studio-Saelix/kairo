import type {
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveIssueGateSnapshot,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveTaskDispatch
} from '../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuObjectiveExecutionCapabilities } from './miotsu-objective-execution-constraints'

export type MiotsuObjectiveMergeRequest = Readonly<{
  objectiveId: string
  issueId: number
  repository: string
  baseBranch: string
  branch: string
  method: 'merge' | 'squash' | 'rebase'
  prUrl: string
  implementationSha: string
  /** The merge is conditional on this head; an adapter must refuse a moved head. */
  expectedHeadSha: string
  expectedBaseSha?: string
  requiredChecks: readonly string[]
}>

export type MiotsuObjectiveDispatchResult =
  | { ok: true; dispatchId: string }
  | {
      ok: false
      message: string
      code?: 'unsupported_capability' | 'not_admitted' | 'launch_failed'
    }

export type MiotsuObjectiveMergeResult =
  | { ok: true; mergeSha: string; targetBranch?: string; mergedAt?: string }
  | {
      ok: false
      message: string
      /** The PR head moved after the head the caller had observed; re-probe instead of merging. */
      code?: 'head_moved' | 'merge_failed' | 'unsupported_capability'
    }

export type MiotsuObjectiveExecutionPorts = Readonly<{
  capabilities?: MiotsuObjectiveExecutionCapabilities
  /** Observes the repository and issue for one completed Task; never trusts the worker's words. */
  probe?: (input: {
    association: MiotsuObjectiveRunAssociation
    objective: MiotsuObjectiveRecord
    binding: MiotsuObjectiveIssueBinding
    taskResult: string | null
  }) => Promise<MiotsuObjectiveIssueGateSnapshot>
  dispatch?: (task: MiotsuObjectiveTaskDispatch) => Promise<MiotsuObjectiveDispatchResult>
  reportEvidence?: (input: {
    association: MiotsuObjectiveRunAssociation
    objective: MiotsuObjectiveRecord
    issueId: number
    taskId: string
  }) => Promise<{ ok: boolean; error?: Readonly<{ message: string }> }>
  /** The explicit `objectives.complete` operation, called only after every required receipt exists. */
  completeObjective?: (input: {
    association: MiotsuObjectiveRunAssociation
    objective: MiotsuObjectiveRecord
    receiptIds: readonly string[]
  }) => Promise<{ ok: boolean; error?: Readonly<{ message: string }> }>
  reportStatus?: (input: {
    association: MiotsuObjectiveRunAssociation
    objective: MiotsuObjectiveRecord
    state: 'executing' | 'blocked' | 'waiting' | 'failed'
    message: string
  }) => Promise<unknown>
  reportUnsupported?: (input: {
    association: MiotsuObjectiveRunAssociation
    objective: MiotsuObjectiveRecord
    message: string
  }) => Promise<unknown>
  merge?: (request: MiotsuObjectiveMergeRequest) => Promise<MiotsuObjectiveMergeResult>
}>
