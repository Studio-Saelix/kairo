import { localMiotsuWorkBranch } from '../../../shared/miotsu/miotsu-objective-branch-scope'
import type { MiotsuBuildRun } from './miotsu-build-ports'
import type {
  MiotsuBuildEngineContext,
  ObjectiveJob,
  PreviousBuildRecord
} from './miotsu-build-objective-types'
import type { MiotsuJobGuard } from './miotsu-job-runner'
import {
  advance,
  markStarted,
  releaseAndBlock,
  startRun,
  stopRunOrHold
} from './miotsu-build-objective-run-actions'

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
    await stopRunOrHold(
      ctx,
      job,
      run.runId,
      'A newer objective revision superseded this attempt.',
      carried
    )
    return
  }
  await markStarted(ctx, job, run.runId, carried.branch, carried)
  await advance(ctx, job, run.runId, carried)
}
