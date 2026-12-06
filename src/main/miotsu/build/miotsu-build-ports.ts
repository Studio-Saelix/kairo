import type {
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuBuildRepositoryMapping } from '../../../shared/miotsu/miotsu-build-types'
import type { BranchPrefixSettings } from '../../../shared/git/branches/branch-prefix'
import type {
  MiotsuBuildRepoOrigin,
  MiotsuBuildRepositoryResolution
} from './miotsu-build-repository-map'

/** The narrowed branch-prefix input, so the engine never reads the whole profile store. */
export type MiotsuBuildBranchPrefixSettings = Pick<BranchPrefixSettings, 'branchPrefix'> &
  Readonly<{ branchPrefixCustom: string }>

export type MiotsuBuildSelection = Readonly<{
  installationId: string
  apiOrigin: string
  account: string
}>

export type MiotsuBuildSettings = Readonly<{
  receiveBuilds: boolean
  allowedRepoIds: readonly string[]
  mappings: readonly MiotsuBuildRepositoryMapping[]
  branchPrefix: MiotsuBuildBranchPrefixSettings
  implementationAgent: string | null
  reviewerAgent: string | null
  disabledTuiAgents: readonly string[]
  agentCmdOverrides: Readonly<Record<string, string>>
}>

export type MiotsuBuildLocalRepo = Readonly<{
  repoId: string
  repoPath: string
  gitUsername: string | null
  /** False for a project whose execution owner is another computer. */
  local: boolean
}>

export type MiotsuBuildWorkspace = Readonly<{
  workspaceId: string
  path: string
  branch: string
  repoId: string | null
}>

export type MiotsuBuildCreateWorkspaceInput = Readonly<{
  repo: MiotsuBuildLocalRepo
  name: string
  displayName: string
  baseBranch: string
  branch: string
}>

export type MiotsuBuildRun = Readonly<{
  runId: string
  branch: string
  repository: string
  baseBranch: string
  started: boolean
}>

export type MiotsuBuildReadResult =
  | { ok: true; objective: MiotsuObjectiveRecord; etagVersion: number }
  | { ok: false; message: string }

export type MiotsuBuildClaimResult =
  | {
      ok: true
      runId: string
      claimId: string
      branch: string
      revision: number
      graphVersion: string
    }
  | { ok: false; message: string }

export type MiotsuBuildEnginePorts = Readonly<{
  now: () => string
  settings: () => MiotsuBuildSettings
  resolveRepository: (input: {
    repositoryRef: string
    provider?: string
    webUrl?: string
    allowedRepoIds: readonly string[]
    mappings: readonly MiotsuBuildRepositoryMapping[]
  }) => Promise<MiotsuBuildRepositoryResolution & { repo?: MiotsuBuildLocalRepo }>
  findWorkspaceByBranch: (branch: string) => Promise<MiotsuBuildWorkspace | null>
  createWorkspace: (input: MiotsuBuildCreateWorkspaceInput) => Promise<MiotsuBuildWorkspace>
  /** The dispatch environment checks, made before the claim so a local gap never fails a revision. */
  verifyWorkspace: (input: {
    workspacePath: string
    origin: MiotsuBuildRepoOrigin
    branch: string
    baseBranch: string
    allowedPaths: readonly string[]
  }) => Promise<{ ok: true } | { ok: false; message: string }>
  readObjective: (
    selection: MiotsuBuildSelection,
    objectiveId: string
  ) => Promise<MiotsuBuildReadResult>
  /** Reads every required issue before the claim so a read failure is a pre-start block. */
  preflightIssues: (input: {
    selection: MiotsuBuildSelection
    objectiveId: string
    issueIds: readonly number[]
  }) => Promise<{ ok: true } | { ok: false; message: string }>
  claim: (input: {
    selection: MiotsuBuildSelection
    objectiveId: string
    branch: string
    repositoryRef: string
    expectedRevision: number
    expectedGraphVersion: string
  }) => Promise<MiotsuBuildClaimResult>
  start: (input: {
    selection: MiotsuBuildSelection
    objectiveId: string
    runId: string
  }) => Promise<{ ok: true } | { ok: false; message: string }>
  /** The scheduler's advance, run once so the first worker starts without waiting for a tick. */
  advance: (input: {
    selection: MiotsuBuildSelection
    objectiveId: string
    runId: string
  }) => Promise<{ ok: true } | { ok: false; message: string }>
  release: (input: {
    selection: MiotsuBuildSelection
    objectiveId: string
    runId: string
    reason: string
  }) => Promise<{ ok: boolean; message?: string }>
  /** Mark the Run fenced in the DB without waiting for workers. */
  fenceRun: (input: {
    selection: MiotsuBuildSelection
    objectiveId: string
    runId: string
    reason: string
  }) => Promise<void>
  /** Fence and stop every active Dispatch, waiting for settlement. */
  stopRun: (input: {
    selection: MiotsuBuildSelection
    objectiveId: string
    runId: string
    reason: string
  }) => Promise<void>
  findRun: (
    selection: MiotsuBuildSelection,
    objectiveId: string,
    revision: number
  ) => Promise<MiotsuBuildRun | null>
  /** The same pre-claim check the dispatch path makes, without changing dispatch behavior. */
  checkAgents: (input: {
    settings: MiotsuBuildSettings
    hasCodeWork: boolean
  }) => Promise<{ ok: true } | { ok: false; message: string }>
  /** Install the scheduler route so it cannot bypass this job mailbox. */
  setAdvanceRouter?: (
    router: (association: MiotsuObjectiveRunAssociation) => Promise<unknown>
  ) => void
  /** Status changes need a renderer broadcast, exactly like push health. */
  onChanged: () => void
  /** Exposed for tests; production leaves it unset. */
  sleep?: (ms: number) => Promise<void>
}>
