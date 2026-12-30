import type { MiotsuObjectiveRecord } from '../../../shared/miotsu/miotsu-objective-types'
import { admitMiotsuObjective } from '../../../shared/miotsu/miotsu-objective-scope'
import {
  localMiotsuWorkBranch,
  isMiotsuWorkBranch
} from '../../../shared/miotsu/miotsu-objective-branch-scope'
import { computeValidatedBranchName } from '../../workspaces/creation/worktree-branch-name'
import { getWorktreeNameGitPlatform } from '../../workspaces/paths/worktree-name-sanitization'
import type { MiotsuBuildSettings } from './miotsu-build-ports'
import type {
  MiotsuBuildEngineContext,
  ObjectiveBuildPlan,
  ObjectiveJob
} from './miotsu-build-objective-types'
import { normalizeRepository, workspaceNames } from './miotsu-build-objective-values'

export type ObjectiveAdmission =
  | { ok: true; plan: ObjectiveBuildPlan }
  | { ok: false; reason: string }

/** Repository mapping, branch, capability and agent checks. It never writes a claim. */
export async function admitObjectiveJob(
  ctx: MiotsuBuildEngineContext,
  job: ObjectiveJob,
  settings: MiotsuBuildSettings,
  objective: MiotsuObjectiveRecord
): Promise<ObjectiveAdmission> {
  const repositoryRef = job.repository ?? objective.repositories[0]?.repositoryRef ?? null
  if (repositoryRef === null) {
    return {
      ok: false,
      reason: 'The objective does not name a repository, so nothing was claimed.'
    }
  }
  if (objective.repositories.length !== 1) {
    return {
      ok: false,
      reason:
        'This objective covers more than one repository. This Kairo version runs one repository per objective, so nothing was claimed.'
    }
  }
  const repository = objective.repositories.find(
    (entry) => normalizeRepository(entry.repositoryRef) === normalizeRepository(repositoryRef)
  )
  if (repository === undefined) {
    return {
      ok: false,
      reason: `The objective names ${repositoryRef}, which is not in its repository mapping, so nothing was claimed.`
    }
  }
  const mapped = await ctx.ports.resolveRepository({
    repositoryRef: repository.repositoryRef,
    ...(repository.provider === undefined ? {} : { provider: repository.provider }),
    ...(repository.webUrl === undefined ? {} : { webUrl: repository.webUrl }),
    allowedRepoIds: settings.allowedRepoIds,
    mappings: settings.mappings
  })
  if (!mapped.ok || mapped.repo === undefined) {
    return {
      ok: false,
      reason: mapped.ok
        ? `The project for ${repository.repositoryRef} is no longer in Kairo, so nothing was claimed.`
        : mapped.reason
    }
  }
  const issues = await ctx.ports.preflightIssues({
    selection: {
      installationId: job.connection.installationId,
      apiOrigin: job.connection.apiOrigin,
      account: job.connection.account
    },
    objectiveId: job.objectiveId,
    issueIds: [...new Set(objective.requiredWork.map((entry) => entry.issueId))]
  })
  if (!issues.ok) {
    return { ok: false, reason: `${issues.message} Nothing was claimed.` }
  }
  const names = workspaceNames(objective, repository.issueIds[0])
  const branch = localMiotsuWorkBranch(
    computeValidatedBranchName(
      names.seed,
      {
        branchPrefix: settings.branchPrefix.branchPrefix,
        branchPrefixCustom: settings.branchPrefix.branchPrefixCustom
      },
      mapped.repo.gitUsername,
      getWorktreeNameGitPlatform(mapped.repo.repoPath, {})
    )
  )
  if (!isMiotsuWorkBranch(repository.baseBranch, branch)) {
    return {
      ok: false,
      reason: `The base branch ${repository.baseBranch} is not a safe Git ref. Nothing was claimed.`
    }
  }
  const admission = admitMiotsuObjective(objective, 'interactive', {
    branch,
    repository: repository.repositoryRef
  })
  if (!admission.ok) {
    return {
      ok: false,
      reason: `Kairo refused this objective: ${admission.message} Nothing was claimed.`
    }
  }
  const agents = await ctx.ports.checkAgents({
    settings,
    hasCodeWork: objective.requiredWork.some((entry) => entry.issueKind === 'code')
  })
  if (!agents.ok) {
    return { ok: false, reason: `${agents.message} Nothing was claimed.` }
  }
  return {
    ok: true,
    plan: {
      settings,
      objective,
      repository,
      repo: mapped.repo,
      names,
      branch,
      origin: mapped.origin
    }
  }
}
