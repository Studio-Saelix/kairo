import type { MiotsuObjectiveRecord } from '../../../shared/miotsu/miotsu-objective-types'
import { isBotMiotsuTarget } from '../../../shared/miotsu/miotsu-build-types'
import { admitObjectiveJob } from './miotsu-build-objective-admission'
import type {
  MiotsuBuildEngineContext,
  ObjectiveBuildPlan,
  ObjectiveJob
} from './miotsu-build-objective-types'
import { selectionOf } from './miotsu-build-objective-values'
import type { MiotsuJobGuard } from './miotsu-job-runner'

export type ForwardClaimValidation =
  | { ok: true; objective: MiotsuObjectiveRecord }
  | { ok: false; reason: string }

/**
 * A claim that moved forward must pass the same intake the frame would run. The existing workspace
 * was built for the admitted plan, so a changed repository or branch waits for its own frame.
 */
export async function validateForwardClaim(
  ctx: MiotsuBuildEngineContext,
  job: ObjectiveJob,
  plan: ObjectiveBuildPlan,
  claimedRevision: number
): Promise<ForwardClaimValidation> {
  const read = await ctx.ports.readObjective(selectionOf(job.connection), job.objectiveId)
  if (!read.ok) {
    return { ok: false, reason: `Kairo could not read the claimed revision: ${read.message}` }
  }
  const objective = read.objective
  if (objective.revision !== claimedRevision) {
    return {
      ok: false,
      reason: `Miotsu is at revision ${objective.revision}, not the claimed ${claimedRevision}; Kairo waits for that revision's frame.`
    }
  }
  const target = objective.target ?? job.target
  if (isBotMiotsuTarget(target)) {
    return {
      ok: false,
      reason:
        'This objective is addressed to a bot. Bot targets are not available in this Kairo version, so the claim was released. Choose a worktree target in Miotsu.'
    }
  }
  if (target !== null && target !== undefined && target !== 'worktree') {
    return {
      ok: false,
      reason: `Kairo cannot run the target "${target}" on this computer, so the claim was released. Choose a worktree target in Miotsu.`
    }
  }
  if (objective.executionTarget.requested === 'ci') {
    return {
      ok: false,
      reason:
        'This objective requests the CI execution target. This Kairo version runs interactive work only, so the claim was released.'
    }
  }
  const settings = ctx.ports.settings()
  if (!settings.receiveBuilds) {
    return {
      ok: false,
      reason:
        'Receive builds from Miotsu is off on this computer. The claim was released and no build started.'
    }
  }
  const admitted = await admitObjectiveJob(
    ctx,
    { ...job, revision: claimedRevision, repository: null },
    settings,
    objective
  )
  if (!admitted.ok) {
    return { ok: false, reason: admitted.reason }
  }
  const next = admitted.plan
  const samePlan =
    next.repository.repositoryRef === plan.repository.repositoryRef &&
    next.repository.baseBranch === plan.repository.baseBranch &&
    next.branch === plan.branch &&
    next.origin.host === plan.origin.host &&
    next.origin.path === plan.origin.path
  if (!samePlan) {
    return {
      ok: false,
      reason: `Revision ${claimedRevision} changes the repository or branch; Kairo released the claim and waits for that revision's frame.`
    }
  }
  return { ok: true, objective }
}

/** Applies a forward claim in the caller's flow; false means the job must return. */
export async function applyForwardClaim(
  ctx: MiotsuBuildEngineContext,
  job: ObjectiveJob,
  plan: ObjectiveBuildPlan,
  claimedRevision: number,
  claimedRunId: string,
  workspace: Readonly<{ repoId: string; workspaceId: string; branch: string }>,
  guard: MiotsuJobGuard
): Promise<boolean> {
  const release = (reason: string): Promise<unknown> =>
    ctx.ports
      .release({
        selection: selectionOf(job.connection),
        objectiveId: job.objectiveId,
        runId: claimedRunId,
        reason
      })
      .catch(() => undefined)
  if (!guard.isCurrent()) {
    await release('A newer objective revision superseded this attempt.')
    return false
  }
  const forward = await validateForwardClaim(ctx, job, plan, claimedRevision)
  if (forward.ok) {
    return true
  }
  await release(forward.reason)
  await ctx.block(job.connection, job.objectiveId, claimedRevision, forward.reason, {
    repoId: workspace.repoId,
    workspaceId: workspace.workspaceId,
    branch: workspace.branch,
    runId: null,
    claimId: null
  })
  return false
}
