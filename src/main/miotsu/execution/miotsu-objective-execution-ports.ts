import type {
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveIssueGateSnapshot,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveTaskDispatch
} from '../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuObjectiveExecutionCapabilities } from './miotsu-objective-execution-constraints'
import type { ObjectiveIssueTransitionResult } from './miotsu-objective-issue-transition'

export type MiotsuObjectiveOpenPullRequest = Readonly<{
  number: number
  url: string
}>

export type MiotsuObjectiveAttemptRetirementRequest = Readonly<{
  repository: string
  branch: string
  baseBranch: string
  issueId: number
  reason: string
  /** The attempt's open pull request; null when it opened none or it already closed. */
  pullRequest: MiotsuObjectiveOpenPullRequest | null
}>

export type MiotsuObjectiveAttemptRetirementResult =
  | {
      ok: true
      closedPullRequest: boolean
      resetBranch: boolean
      baseSha: string
    }
  | { ok: false; message: string }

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

/** Refresh the objective branch onto the pinned base, optionally proving the tree with its tests. */
export type MiotsuObjectiveBranchSyncRequest = Readonly<{
  repository: string
  branch: string
  baseBranch: string
  /** Every prerequisite merge the base must already contain before the branch is admitted. */
  requiredMergeShas: readonly string[]
  runTests: boolean
}>

export type MiotsuObjectiveBranchSyncResult =
  | {
      ok: true
      baseSha: string
      headSha: string
      tests?: readonly {
        command: string
        status: 'passed' | 'failed' | 'skipped'
        exitCode?: number
      }[]
    }
  | {
      ok: false
      code: 'base_missing_merge' | 'sync_conflict' | 'tests_failed' | 'sync_failed'
      message: string
      conflictingFiles?: readonly string[]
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
  /** Moves the issue to its completed Planning state with the Run principal's credential. */
  transitionIssue?: (input: {
    association: MiotsuObjectiveRunAssociation
    issueId: number
    principalId: string
  }) => Promise<ObjectiveIssueTransitionResult>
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
  /** Fetches the pinned base, proves it contains every prerequisite merge and rebases the branch. */
  syncBranch?: (
    request: MiotsuObjectiveBranchSyncRequest
  ) => Promise<MiotsuObjectiveBranchSyncResult>
  /** Reads an open pull request that predates this attempt so it is never reused as fresh evidence. */
  findOpenPullRequest?: (input: {
    repository: string
    branch: string
    baseBranch: string
  }) => Promise<
    | { ok: true; pullRequest: MiotsuObjectiveOpenPullRequest | null }
    | { ok: false; message: string }
  >
  /**
   * Retires a failed attempt: closes its pull request with the reason and resets the shared
   * objective branch to the fetched base, so the next issue never inherits the failed change.
   */
  retireAttempt?: (
    request: MiotsuObjectiveAttemptRetirementRequest
  ) => Promise<MiotsuObjectiveAttemptRetirementResult>
}>
