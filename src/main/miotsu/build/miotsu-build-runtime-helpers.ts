import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { Repo } from '../../../shared/repository/repo-types'
import type { MiotsuObjectiveRunAssociation } from '../../../shared/miotsu/miotsu-objective-types'
import type {
  MiotsuBuildLocalRepo,
  MiotsuBuildSelection,
  MiotsuBuildSettings
} from './miotsu-build-ports'
import { getMiotsuIssueService } from '../issues/miotsu-issue-service'
import type { MiotsuBuildRepoCandidate, MiotsuBuildRepoOrigin } from './miotsu-build-repository-map'
import { parseMiotsuRepositoryRef } from './miotsu-build-repository-map'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import {
  agentCommandOverrideDetectionOptions,
  detectInstalledAgents
} from '../../preflight/installed-agent-detection'
import { isTuiAgent } from '../../../shared/agent-launch/catalog/tui-agent-config'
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
  const installed = await detectInstalledAgents(
    undefined,
    agentCommandOverrideDetectionOptions(settings.agentCmdOverrides)
  )
  if (settings.disabledTuiAgents.includes(implementationAgent)) {
    return {
      ok: false,
      message: `The default agent ${implementationAgent} is disabled. Enable it or choose another in Settings > Agents.`
    }
  }
  if (!isTuiAgent(implementationAgent) || !installed.includes(implementationAgent)) {
    return {
      ok: false,
      message: `The default agent ${implementationAgent} is not installed on this computer. Install it or choose another in Settings > Agents.`
    }
  }
  if (!hasCodeWork) {
    return { ok: true }
  }
  const reviewer = selectObjectiveReviewAgent({
    configured: settings.reviewerAgent,
    installed,
    disabled: settings.disabledTuiAgents,
    implementationAgent
  })
  return reviewer.ok ? { ok: true } : { ok: false, message: reviewer.message }
}

export async function listBuildProjects(
  runtime: OrcaRuntimeService
): Promise<readonly { repoId: string; displayName: string; origin: string | null }[]> {
  const projects: { repoId: string; displayName: string; origin: string | null }[] = []
  for (const repo of runtime.parts.catalog.listRepos()) {
    const origin = await originIdentity(repo)
    projects.push({
      repoId: repo.id,
      displayName: repo.displayName,
      origin: origin === null ? null : `${origin.host}/${origin.path}`
    })
  }
  return projects
}

export async function preflightObjectiveIssues(
  selection: MiotsuBuildSelection,
  issueIds: readonly number[]
): Promise<{ ok: true } | { ok: false; message: string }> {
  for (const issueId of issueIds) {
    const result = await getMiotsuIssueService().getContext({
      ...selection,
      issue: String(issueId)
    })
    if (!result.ok) {
      return {
        ok: false,
        message: `issue unavailable: Miotsu did not return issue ${issueId} (${result.error.message}).`
      }
    }
  }
  return { ok: true }
}

export async function verifyWorkspace(input: {
  workspacePath: string
  origin: MiotsuBuildRepoOrigin
  branch: string
  baseBranch: string
  allowedPaths: readonly string[]
}): Promise<{ ok: true } | { ok: false; message: string }> {
  const run = (args: string[]) => gitExecFileAsync(args, { cwd: input.workspacePath })
  try {
    const remote = await run(['remote', 'get-url', 'origin'])
    const identity = parseMiotsuRepositoryRef(remote.stdout)
    if (
      identity === null ||
      identity.host !== input.origin.host ||
      identity.path !== input.origin.path
    ) {
      return {
        ok: false,
        message: `The new workspace origin is not ${input.origin.host}/${input.origin.path}.`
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
  const repos = runtime.parts.catalog.listRepos().filter((repo) => wanted.has(repo.id))
  const candidates: Candidate[] = []
  for (const repo of repos) {
    const local = getRepoExecutionHostId(repo) === 'local'
    candidates.push({
      repoId: repo.id,
      origin: await originIdentity(repo),
      local,
      repo: {
        repoId: repo.id,
        repoPath: repo.path,
        gitUsername: repo.gitUsername ?? null,
        local
      }
    })
  }
  return candidates
}

/** Only origin counts; an upstream or another remote never authorizes a build. */
async function originIdentity(repo: Repo): Promise<MiotsuBuildRepoOrigin | null> {
  try {
    const remote = await gitExecFileAsync(['remote', 'get-url', 'origin'], { cwd: repo.path })
    const identity = parseMiotsuRepositoryRef(remote.stdout)
    return identity === null || identity.host === null
      ? null
      : { host: identity.host, path: identity.path }
  } catch {
    return null
  }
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
