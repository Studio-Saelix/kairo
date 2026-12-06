import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { Repo } from '../../../shared/repository/repo-types'
import type { MiotsuObjectiveRunAssociation } from '../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuBuildLocalRepo, MiotsuBuildSettings } from './miotsu-build-ports'
import type { MiotsuBuildRepoCandidate } from './miotsu-build-repository-map'
import { normalizeMiotsuRepositoryRef } from './miotsu-build-repository-map'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  deriveGitRemoteIdentity,
  normalizeGitRemoteUrl
} from '../../../shared/git/remotes/git-remote-identity'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { parseGitHubRemoteIdentity } from '../../github/repositories/github-remote-identity-parsing'
import {
  agentCommandOverrideDetectionOptions,
  detectInstalledAgents
} from '../../preflight/installed-agent-detection'
import { selectObjectiveReviewAgent } from '../execution/miotsu-objective-reviewer-selection'
import { pathAllowedByObjective } from '../execution/miotsu-objective-path-allowlist'
import { redactMiotsuSecretText } from '../../../shared/miotsu/miotsu-secret-redaction'

export function buildSettings(store: Pick<Store, 'getSettings'>): MiotsuBuildSettings {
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

export async function checkAgents(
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

export async function verifyWorkspace(input: {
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

export async function repositoryCandidates(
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

export function localRunOf(association: MiotsuObjectiveRunAssociation | null): {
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
