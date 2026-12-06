import { localMiotsuWorkBranch } from '../../../shared/miotsu/miotsu-objective-branch-scope'
import type { MiotsuBuildRun } from './miotsu-build-ports'
import type {
  MiotsuBuildEngineContext,
  ObjectiveBuildPlan,
  ObjectiveJob,
  PreviousBuildRecord
} from './miotsu-build-objective-types'
import type { MiotsuJobGuard } from './miotsu-job-runner'
import { selectionOf } from './miotsu-build-objective-values'
import {
  advance,
  ensureWorkspace,
  markStarted,
  releaseAndBlock,
  startRun,
  stopRun
} from './miotsu-build-objective-run-actions'

/** Creates or reuses the work branch, proves the environment, then claims and starts. */
export async function beginObjectiveJob(
  ctx: MiotsuBuildEngineContext,
  job: ObjectiveJob,
  plan: ObjectiveBuildPlan,
  previous: PreviousBuildRecord,
  guard: MiotsuJobGuard
): Promise<void> {
  const { repository, repo, names, branch } = plan
  if (!ctx.ports.settings().receiveBuilds) {
    await ctx.block(
      job.connection,
      job.objectiveId,
      job.revision,
      'Receive builds from Miotsu was turned off before this build started. Nothing was claimed.',
      previous
    )
    return
  }
  await ctx.put(job.connection, {
    objectiveId: job.objectiveId,
    revision: job.revision,
    stage: 'waiting',
    reason: null,
    branch,
    repoId: repo.repoId,
    workspaceId: previous?.workspaceId ?? null,
    runId: null,
    claimId: null
  })
  if (!guard.isCurrent()) {
    return
  }
  const workspace = await ensureWorkspace(ctx, repo, names, repository.baseBranch, branch)
  if (!workspace.ok) {
    await ctx.block(job.connection, job.objectiveId, job.revision, workspace.message, previous)
    return
  }
  const localBranch = localMiotsuWorkBranch(workspace.workspace.branch)
  await ctx.put(job.connection, {
    objectiveId: job.objectiveId,
    revision: job.revision,
    stage: 'workspace',
    reason: null,
    branch: localBranch,
    repoId: repo.repoId,
    workspaceId: workspace.workspace.workspaceId,
    runId: null,
    claimId: null
  })
  if (!guard.isCurrent()) {
    return
  }
  const verified = await ctx.ports.verifyWorkspace({
    workspacePath: workspace.workspace.path,
    origin: plan.origin,
    branch: localBranch,
    baseBranch: repository.baseBranch,
    allowedPaths: repository.allowedPaths ?? []
  })
  if (!verified.ok) {
    await ctx.block(
      job.connection,
      job.objectiveId,
      job.revision,
      `${verified.message} Nothing was claimed.`,
      {
        repoId: repo.repoId,
        workspaceId: workspace.workspace.workspaceId,
        branch: localBranch,
        runId: null,
        claimId: null
      }
    )
    return
  }
  if (!guard.isCurrent()) {
    return
  }
  if (!ctx.ports.settings().receiveBuilds) {
    await ctx.block(
      job.connection,
      job.objectiveId,
      job.revision,
      'Receive builds from Miotsu was turned off before the claim. Nothing was claimed.',
      {
        repoId: repo.repoId,
        workspaceId: workspace.workspace.workspaceId,
        branch: localBranch,
        runId: null,
        claimId: null
      }
    )
    return
  }
  const claimed = await ctx.ports.claim({
    selection: selectionOf(job.connection),
    objectiveId: job.objectiveId,
    branch: localBranch,
    repositoryRef: repository.repositoryRef,
    expectedRevision: plan.objective.revision,
    expectedGraphVersion: plan.objective.document.graphVersion
  })
  if (!claimed.ok) {
    await ctx.block(job.connection, job.objectiveId, job.revision, claimed.message, {
      repoId: repo.repoId,
      workspaceId: workspace.workspace.workspaceId,
      branch: localBranch,
      runId: null,
      claimId: null
    })
    return
  }
  if (
    claimed.revision < job.revision ||
    (claimed.revision === job.revision &&
      claimed.graphVersion !== plan.objective.document.graphVersion)
  ) {
    await ctx.ports
      .release({
        selection: selectionOf(job.connection),
        objectiveId: job.objectiveId,
        runId: claimed.runId,
        reason: 'The claim returned a different revision or graph version.'
      })
      .catch(() => undefined)
    await ctx.block(
      job.connection,
      job.objectiveId,
      job.revision,
      'The claim returned an older or changed graph; it was released.',
      {
        repoId: repo.repoId,
        workspaceId: workspace.workspace.workspaceId,
        branch: localBranch,
        runId: null,
        claimId: null
      }
    )
    return
  }
  // Miotsu may have advanced while the claim waited; the Run is bound to the claimed revision.
  const effectiveJob: ObjectiveJob =
    claimed.revision === job.revision ? job : { ...job, revision: claimed.revision }
  const claimedBranch = localMiotsuWorkBranch(claimed.branch)
  await ctx.put(effectiveJob.connection, {
    objectiveId: effectiveJob.objectiveId,
    revision: effectiveJob.revision,
    stage: 'claimed',
    reason: null,
    branch: claimedBranch,
    repoId: repo.repoId,
    workspaceId: workspace.workspace.workspaceId,
    runId: claimed.runId,
    claimId: claimed.claimId
  })
  if (!guard.isCurrent()) {
    await ctx.ports
      .release({
        selection: selectionOf(effectiveJob.connection),
        objectiveId: effectiveJob.objectiveId,
        runId: claimed.runId,
        reason: 'A newer objective revision superseded this attempt.'
      })
      .catch(() => undefined)
    return
  }
  if (!ctx.ports.settings().receiveBuilds) {
    await ctx.ports
      .release({
        selection: selectionOf(effectiveJob.connection),
        objectiveId: effectiveJob.objectiveId,
        runId: claimed.runId,
        reason: 'Receive builds from Miotsu was turned off before start.'
      })
      .catch(() => undefined)
    await ctx.block(
      effectiveJob.connection,
      effectiveJob.objectiveId,
      effectiveJob.revision,
      'Receive builds from Miotsu was turned off before start; the claim was released.',
      {
        repoId: repo.repoId,
        workspaceId: workspace.workspace.workspaceId,
        branch: claimedBranch,
        runId: null,
        claimId: null
      }
    )
    return
  }
  const started = await startRun(ctx, effectiveJob, claimed.runId)
  if (!started.ok) {
    await releaseAndBlock(ctx, effectiveJob, claimed.runId, started.message, {
      repoId: repo.repoId,
      workspaceId: workspace.workspace.workspaceId,
      branch: claimedBranch,
      claimId: claimed.claimId,
      runId: claimed.runId
    })
    return
  }
  const carried = {
    repoId: repo.repoId,
    workspaceId: workspace.workspace.workspaceId,
    claimId: claimed.claimId,
    branch: claimedBranch
  }
  if (!guard.isCurrent()) {
    await stopRun(
      ctx,
      effectiveJob,
      claimed.runId,
      'A newer objective revision superseded this attempt.'
    )
    return
  }
  await markStarted(ctx, effectiveJob, claimed.runId, claimedBranch, carried)
  if (!guard.isCurrent()) {
    await stopRun(
      ctx,
      effectiveJob,
      claimed.runId,
      'A newer objective revision superseded this attempt.'
    )
    return
  }
  await advance(ctx, effectiveJob, claimed.runId, carried)
}

/** A claim or Run that survived a crash continues without a second workspace or Run. */
export async function resumeObjectiveJob(
  ctx: MiotsuBuildEngineContext,
  job: ObjectiveJob,
  run: MiotsuBuildRun,
  previous: PreviousBuildRecord,
  guard: MiotsuJobGuard
): Promise<void> {
  if (!guard.isCurrent()) {
    return
  }
  await ctx.put(job.connection, {
    objectiveId: job.objectiveId,
    revision: job.revision,
    stage: 'claimed',
    reason: null,
    branch: localMiotsuWorkBranch(run.branch),
    repoId: previous?.repoId ?? null,
    workspaceId: previous?.workspaceId ?? null,
    runId: run.runId,
    claimId: previous?.claimId ?? null
  })
  if (!guard.isCurrent()) {
    return
  }
  const started = await startRun(ctx, job, run.runId)
  if (!started.ok) {
    await releaseAndBlock(ctx, job, run.runId, started.message, previous)
    return
  }
  const carried = {
    repoId: previous?.repoId ?? null,
    workspaceId: previous?.workspaceId ?? null,
    claimId: previous?.claimId ?? null,
    branch: localMiotsuWorkBranch(run.branch)
  }
  if (!guard.isCurrent()) {
    await stopRun(ctx, job, run.runId, 'A newer objective revision superseded this attempt.')
    return
  }
  await markStarted(ctx, job, run.runId, carried.branch, carried)
  await advance(ctx, job, run.runId, carried)
}
