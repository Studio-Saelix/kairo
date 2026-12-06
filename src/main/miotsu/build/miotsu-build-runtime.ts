/* eslint-disable max-lines -- Why: one adapter file keeps the build settings, repository identity and workspace checks on the same git and runtime seams they constrain. */
import { applicationHomePath } from '../../../shared/app-lifecycle/identity/application-home'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'
import type { MiotsuObjectiveRunAssociation } from '../../../shared/miotsu/miotsu-objective-types'
import {
  deriveGitRemoteIdentity,
  normalizeGitRemoteUrl
} from '../../../shared/git/remotes/git-remote-identity'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import { localMiotsuWorkBranch } from '../../../shared/miotsu/miotsu-objective-branch-scope'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { Store } from '../../persistence/loading-store/store'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { parseGitHubRemoteIdentity } from '../../github/repositories/github-remote-identity-parsing'
import { pathAllowedByObjective } from '../execution/miotsu-objective-path-allowlist'
import { redactMiotsuSecretText } from '../../../shared/miotsu/miotsu-secret-redaction'
import {
  agentCommandOverrideDetectionOptions,
  detectInstalledAgents
} from '../../preflight/installed-agent-detection'
import { selectObjectiveReviewAgent } from '../execution/miotsu-objective-reviewer-selection'
import { getMiotsuObjectiveService } from '../execution/miotsu-objective-scheduler'
import { MiotsuBuildEngine } from './miotsu-build-engine'
import type {
  MiotsuBuildEnginePorts,
  MiotsuBuildLocalRepo,
  MiotsuBuildSettings
} from './miotsu-build-ports'
import {
  normalizeMiotsuRepositoryRef,
  resolveMiotsuBuildRepository,
  type MiotsuBuildRepoCandidate
} from './miotsu-build-repository-map'
import { MiotsuBuildStore } from './miotsu-build-store'

export type MiotsuBuildRuntimeDeps = Readonly<{
  runtime: OrcaRuntimeService
  store: Pick<Store, 'getSettings'>
  onChanged: () => void
}>

/** The real build engine: orchestration worker placement, worktree.create and the objective service. */
export function createMiotsuBuildEngine(deps: MiotsuBuildRuntimeDeps): MiotsuBuildEngine {
  const { runtime } = deps
  const db = runtime.getOrchestrationDb()
  const service = () => getMiotsuObjectiveService(db, runtime)
  const ports: MiotsuBuildEnginePorts = {
    now: () => new Date().toISOString(),
    settings: () => buildSettings(deps.store),
    resolveRepository: async (input) => {
      const candidates = await repositoryCandidates(runtime, [
        ...input.allowedRepoIds,
        ...input.mappings.map((entry) => entry.repoId)
      ])
      const resolved = resolveMiotsuBuildRepository({
        ...input,
        candidates: candidates.map(({ repoId, remoteIdentityRefs, local }) => ({
          repoId,
          remoteIdentityRefs,
          local
        }))
      })
      if (!resolved.ok) {
        return resolved
      }
      const repo = candidates.find((entry) => entry.repoId === resolved.repoId)?.repo
      return repo === undefined ? resolved : { ...resolved, repo }
    },
    findWorkspaceByBranch: async (branch) => {
      try {
        const listed = await runtime.listWorkspaceReferences(`branch:${branch}`)
        return {
          workspaceId: listed.worktree.id,
          path: listed.worktree.path,
          branch: localMiotsuWorkBranch(listed.worktree.branch ?? branch),
          repoId: getRepoIdFromWorktreeId(listed.worktree.id)
        }
      } catch {
        return null
      }
    },
    createWorkspace: async (input) => {
      const result = await runtime.createManagedWorktree({
        repoSelector: input.repo.repoId,
        name: input.name,
        nameWasGenerated: false,
        displayName: input.displayName,
        baseBranch: input.baseBranch,
        branchNameOverride: input.branch,
        branchIntent: 'create-exact',
        setupDecision: 'inherit',
        activate: false
      })
      return {
        workspaceId: result.worktree.id,
        path: result.worktree.path,
        branch: localMiotsuWorkBranch(result.worktree.branch ?? input.branch),
        repoId: input.repo.repoId
      }
    },
    verifyWorkspace: (input) => verifyWorkspace(input),
    readObjective: async (selection, objectiveId) => {
      const result = await service().read({
        ...selection,
        objective: objectiveId
      })
      return result.ok
        ? { ok: true, objective: result.objective, etagVersion: result.etagVersion }
        : { ok: false, message: result.error.message }
    },
    claim: async (input) => {
      const result = await service().claim({
        ...input.selection,
        objective: input.objectiveId,
        branch: input.branch,
        repository: input.repositoryRef,
        executionTarget: 'interactive'
      })
      return result.ok
        ? {
            ok: true,
            runId: result.association.runId,
            claimId: result.claimId,
            branch: result.association.branch
          }
        : { ok: false, message: result.error.message }
    },
    start: async (input) => {
      const result = await service().start({
        ...input.selection,
        objective: input.objectiveId,
        runId: input.runId
      })
      return result.ok ? { ok: true } : { ok: false, message: result.error.message }
    },
    advance: async (input) => {
      const association = db.getMiotsuObjectiveRunByRunId(input.runId)
      if (association === null || association.objectiveId !== input.objectiveId) {
        return { ok: false, message: 'The started Run is not in the local orchestration store.' }
      }
      const read = await service().read({
        ...input.selection,
        objective: input.objectiveId
      })
      if (!read.ok) {
        return { ok: false, message: read.error.message }
      }
      const advanced = await service().executor.advance(association, read.objective)
      return advanced.ok
        ? { ok: true }
        : {
            ok: false,
            message: 'Kairo could not start the objective workers; the Run is held.'
          }
    },
    release: async (input) => {
      const result = await service().release({
        ...input.selection,
        objective: input.objectiveId,
        runId: input.runId,
        reason: input.reason
      })
      return result.ok ? { ok: true } : { ok: false, message: result.error.message }
    },
    stopRun: async (input) => {
      service().stopExecution({
        objective: input.objectiveId,
        runId: input.runId,
        reason: input.reason
      })
    },
    findRun: async (selection, objectiveId, revision) =>
      localRunOf(
        db.getMiotsuObjectiveRun({
          installationId: selection.installationId,
          apiOrigin: selection.apiOrigin,
          account: selection.account,
          objectiveId,
          revision
        })
      ),
    checkAgents: async (input) => checkAgents(input.settings, input.hasCodeWork),
    onChanged: deps.onChanged
  }
  return new MiotsuBuildEngine(
    new MiotsuBuildStore({ baseDirectory: applicationHomePath() }),
    ports
  )
}

function buildSettings(store: Pick<Store, 'getSettings'>): MiotsuBuildSettings {
  const settings = store.getSettings()
  return {
    receiveBuilds: settings.miotsuReceiveBuilds !== false,
    allowedRepoIds: settings.miotsuBuildRepoIds ?? [],
    mappings: settings.miotsuBuildRepositoryMappings ?? [],
    branchPrefix: {
      branchPrefix: settings.branchPrefix,
      branchPrefixCustom: settings.branchPrefixCustom ?? ''
    },
    implementationAgent: settings.defaultTuiAgent ?? null,
    reviewerAgent: settings.objectiveReviewerAgent ?? null,
    disabledTuiAgents: settings.disabledTuiAgents ?? [],
    agentCmdOverrides: settings.agentCmdOverrides ?? {}
  }
}

async function checkAgents(
  settings: MiotsuBuildSettings,
  hasCodeWork: boolean
): Promise<{ ok: true } | { ok: false; message: string }> {
  const implementationAgent = settings.implementationAgent
  if (implementationAgent === null || implementationAgent.trim().length === 0) {
    return {
      ok: false,
      message:
        'No default agent is configured. Choose one in Settings > Agents so this build can start.'
    }
  }
  if (implementationAgent === 'blank') {
    return {
      ok: false,
      message:
        'The default agent is set to no agent. Choose an installed agent in Settings > Agents so this build can start.'
    }
  }
  if (!hasCodeWork) {
    return { ok: true }
  }
  const installed = await detectInstalledAgents(
    undefined,
    agentCommandOverrideDetectionOptions(settings.agentCmdOverrides)
  )
  const reviewer = selectObjectiveReviewAgent({
    configured: settings.reviewerAgent,
    installed,
    disabled: settings.disabledTuiAgents,
    implementationAgent
  })
  return reviewer.ok ? { ok: true } : { ok: false, message: reviewer.message }
}

async function verifyWorkspace(input: {
  workspacePath: string
  repositoryRef: string
  branch: string
  baseBranch: string
  allowedPaths: readonly string[]
}): Promise<{ ok: true } | { ok: false; message: string }> {
  const run = (args: string[]) => gitExecFileAsync(args, { cwd: input.workspacePath })
  try {
    const remote = await run(['remote', 'get-url', 'origin'])
    const identity = parseGitHubRemoteIdentity(remote.stdout)
    if (
      identity === null ||
      `${identity.owner}/${identity.repo}`.toLowerCase() !== input.repositoryRef.toLowerCase()
    ) {
      return {
        ok: false,
        message: `The new workspace origin does not name the bound repository ${input.repositoryRef}.`
      }
    }
    const branch = await run(['rev-parse', '--abbrev-ref', 'HEAD'])
    if (branch.stdout.trim() !== input.branch) {
      return {
        ok: false,
        message: `The new workspace is on ${branch.stdout.trim()}, not the work branch ${input.branch}.`
      }
    }
    const base = await run(['rev-parse', '--verify', `${input.baseBranch}^{commit}`])
    await run(['merge-base', '--is-ancestor', base.stdout.trim(), 'HEAD'])
    if (input.allowedPaths.length > 0) {
      const status = await run(['status', '--porcelain'])
      const outside = status.stdout
        .split('\n')
        .map((line) => line.slice(3).trim())
        .filter((file) => file.length > 0 && !pathAllowedByObjective(file, input.allowedPaths))
      if (outside.length > 0) {
        return {
          ok: false,
          message: `The new workspace already changes ${outside.slice(0, 5).join(', ')}, outside the objective's allowed paths.`
        }
      }
    }
    await run(['fetch', '--prune', 'origin'])
    return { ok: true }
  } catch (error) {
    return {
      ok: false,
      message: redactMiotsuSecretText(
        `The new workspace cannot prove its repository, branch and base: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    }
  }
}

type Candidate = MiotsuBuildRepoCandidate & { repo: MiotsuBuildLocalRepo }

async function repositoryCandidates(
  runtime: OrcaRuntimeService,
  repoIds: readonly string[]
): Promise<readonly Candidate[]> {
  const wanted = new Set(repoIds)
  const repos = runtime.listRepos().filter((repo) => wanted.has(repo.id))
  const candidates: Candidate[] = []
  for (const repo of repos) {
    candidates.push({
      repoId: repo.id,
      remoteIdentityRefs: await remoteIdentityRefs(repo),
      local: getRepoExecutionHostId(repo) === 'local',
      repo: {
        repoId: repo.id,
        repoPath: repo.path,
        gitUsername: repo.gitUsername ?? null,
        local: getRepoExecutionHostId(repo) === 'local'
      }
    })
  }
  return candidates
}

async function remoteIdentityRefs(repo: Repo): Promise<readonly string[]> {
  const refs = new Set<string>()
  const upstream = repo.upstream
  if (upstream !== null && upstream !== undefined) {
    refs.add(`${upstream.owner}/${upstream.repo}`)
  }
  const persisted = repo.gitRemoteIdentity?.canonicalKey
  if (persisted !== undefined && persisted !== null) {
    const ref = normalizeMiotsuRepositoryRef(persisted)
    if (ref !== null) {
      refs.add(ref)
    }
  }
  try {
    const remotes = await gitExecFileAsync(['remote', '-v'], { cwd: repo.path })
    const identity = deriveGitRemoteIdentity(remotes.stdout)
    if (identity !== null) {
      const ref = normalizeMiotsuRepositoryRef(identity.canonicalKey)
      if (ref !== null) {
        refs.add(ref)
      }
    }
    for (const line of remotes.stdout.split(/\r?\n/)) {
      const url = line.split(/\s+/)[1]
      if (url === undefined) {
        continue
      }
      const canonical = normalizeGitRemoteUrl(url)
      const ref = canonical === null ? null : normalizeMiotsuRepositoryRef(canonical)
      if (ref !== null) {
        refs.add(ref)
      }
    }
  } catch {
    // A missing path or remote leaves only the persisted identity.
  }
  return [...refs]
}

function localRunOf(association: MiotsuObjectiveRunAssociation | null): {
  runId: string
  branch: string
  repository: string
  baseBranch: string
  started: boolean
} | null {
  if (association === null || association.connectionState === 'retired') {
    return null
  }
  return {
    runId: association.runId,
    branch: association.branch,
    repository: association.repository,
    baseBranch: association.baseBranch,
    started: association.started
  }
}
