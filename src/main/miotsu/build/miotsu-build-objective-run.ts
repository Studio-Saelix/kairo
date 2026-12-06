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
  const claimed = await ctx.ports.claim({
    selection: selectionOf(job.connection),
    objectiveId: job.objectiveId,
    branch: localBranch,
    repositoryRef: repository.repositoryRef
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
  const claimedBranch = localMiotsuWorkBranch(claimed.branch)
  await ctx.put(job.connection, {
    objectiveId: job.objectiveId,
    revision: job.revision,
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
        selection: selectionOf(job.connection),
        objectiveId: job.objectiveId,
        runId: claimed.runId,
        reason: 'A newer objective revision superseded this attempt.'
      })
      .catch(() => undefined)
    return
  }
  const started = await startRun(ctx, job, claimed.runId)
  if (!started.ok) {
    await releaseAndBlock(ctx, job, claimed.runId, started.message, {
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
    await stopRun(ctx, job, claimed.runId, 'A newer objective revision superseded this attempt.')
    return
  }
  await markStarted(ctx, job, claimed.runId, claimedBranch, carried)
  if (!guard.isCurrent()) {
    await stopRun(ctx, job, claimed.runId, 'A newer objective revision superseded this attempt.')
    return
  }
  await advance(ctx, job, claimed.runId, carried)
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

/** A running Run is recorded as running; it is never started again. */
export async function recordRunningJob(
  ctx: MiotsuBuildEngineContext,
  job: ObjectiveJob,
  run: MiotsuBuildRun,
  previous: PreviousBuildRecord
): Promise<void> {
  await ctx.put(job.connection, {
    objectiveId: job.objectiveId,
    revision: job.revision,
    stage: 'started',
    reason: null,
    branch: localMiotsuWorkBranch(run.branch),
    repoId: previous?.repoId ?? null,
    workspaceId: previous?.workspaceId ?? null,
    runId: run.runId,
    claimId: previous?.claimId ?? null
  })
}
