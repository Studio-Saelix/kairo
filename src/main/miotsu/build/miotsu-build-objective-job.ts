import {
  isBotMiotsuTarget,
  isTerminalMiotsuObjectiveStatus
} from '../../../shared/miotsu/miotsu-build-types'
import { localMiotsuWorkBranch } from '../../../shared/miotsu/miotsu-objective-branch-scope'
import type { MiotsuBuildRecord } from './miotsu-build-store'
import { miotsuBuildConnectionKey } from './miotsu-build-store'
import { admitObjectiveJob } from './miotsu-build-objective-admission'
import { beginObjectiveJob } from './miotsu-build-objective-run'
import { resumeObjectiveJob } from './miotsu-build-objective-resume'
import type { MiotsuBuildEngineContext, ObjectiveJob } from './miotsu-build-objective-types'
import type { MiotsuJobGuard } from './miotsu-job-runner'
import { selectionOf } from './miotsu-build-objective-values'

const BOT_REFUSAL =
  'This objective is addressed to a bot. Bot targets are not available in this Kairo version, so nothing was claimed. Choose a worktree target in Miotsu.'

/** The one engine entry point for an objective frame, a reset replay or a reconnect. */
export async function startObjectiveJob(
  ctx: MiotsuBuildEngineContext,
  job: ObjectiveJob,
  guard: MiotsuJobGuard
): Promise<void> {
  if (!guard.isCurrent()) {
    return
  }
  const settings = ctx.ports.settings()
  if (!settings.receiveBuilds) {
    await ctx.block(
      job.connection,
      job.objectiveId,
      job.revision,
      'Receive builds from Miotsu is off on this computer. Turn it on in Settings > Integrations > Miotsu to start the next objective.',
      null
    )
    return
  }
  const stored = await ctx.store.get(miotsuBuildConnectionKey(job.connection), job.objectiveId)
  if (stored !== null && stored.revision > job.revision) {
    return
  }
  if (stored !== null && stored.revision < job.revision && stored.runId !== null) {
    // A newer revision first stops the live Run; only then may it own the branch.
    const reason = `A newer objective revision ${job.revision} arrived; this Run stopped.`
    try {
      await ctx.ports.fenceRun({
        selection: selectionOf(job.connection),
        objectiveId: job.objectiveId,
        runId: stored.runId,
        reason
      })
      await ctx.ports.stopRun({
        selection: selectionOf(job.connection),
        objectiveId: job.objectiveId,
        runId: stored.runId,
        reason
      })
    } catch (error) {
      await ctx.put(job.connection, {
        objectiveId: job.objectiveId,
        revision: job.revision,
        stage: 'stopping',
        reason: `stopping: ${error instanceof Error ? error.message : String(error)}`,
        branch: stored.branch,
        repoId: stored.repoId,
        workspaceId: stored.workspaceId,
        runId: stored.runId,
        claimId: stored.claimId
      })
      return
    }
  }
  // A new revision never inherits the previous revision's branch or workspace.
  let previous: MiotsuBuildRecord | null =
    stored !== null && stored.revision === job.revision ? stored : null
  if (
    (previous?.stage === 'stopping' ||
      (previous?.stage === 'blocked' && previous.reason?.startsWith('stopping:') === true)) &&
    previous.runId !== null
  ) {
    try {
      await ctx.ports.stopRun({
        selection: selectionOf(job.connection),
        objectiveId: job.objectiveId,
        runId: previous.runId,
        reason: 'Retry the stop that a newer revision needs.'
      })
    } catch (error) {
      await ctx.put(job.connection, {
        objectiveId: job.objectiveId,
        revision: job.revision,
        stage: 'stopping',
        reason: `stopping: ${error instanceof Error ? error.message : String(error)}`,
        branch: previous.branch,
        repoId: previous.repoId,
        workspaceId: previous.workspaceId,
        runId: previous.runId,
        claimId: previous.claimId
      })
      return
    }
    await ctx.put(job.connection, {
      objectiveId: job.objectiveId,
      revision: job.revision,
      stage: 'waiting',
      reason: null,
      branch: previous.branch,
      repoId: previous.repoId,
      workspaceId: previous.workspaceId,
      runId: null,
      claimId: null
    })
    previous = null
  }
  const terminalFrame = ['completed', 'failed', 'cancelled'].includes(job.status)
  if (previous !== null) {
    if (
      (previous.stage === 'started' && !terminalFrame) ||
      previous.stage === 'cancelled' ||
      previous.stage === 'done'
    ) {
      return
    }
    if (previous.stage === 'blocked' && !job.resume) {
      return
    }
  }
  if (isBotMiotsuTarget(job.target)) {
    await ctx.block(job.connection, job.objectiveId, job.revision, BOT_REFUSAL, previous)
    return
  }

  const selection = selectionOf(job.connection)
  const read = await ctx.ports.readObjective(selection, job.objectiveId)
  if (!read.ok) {
    await ctx.block(
      job.connection,
      job.objectiveId,
      job.revision,
      `Kairo could not read this objective from Miotsu: ${read.message} Nothing was claimed.`,
      previous
    )
    return
  }
  const objective = read.objective
  if (objective.revision !== job.revision) {
    if (objective.revision < job.revision) {
      await ctx.block(
        job.connection,
        job.objectiveId,
        job.revision,
        `Miotsu is still at revision ${objective.revision}; Kairo is waiting for revision ${job.revision}.`,
        previous
      )
    }
    return
  }
  if (isTerminalMiotsuObjectiveStatus(objective.status)) {
    await ctx.finish(job.connection, job.objectiveId, job.revision, previous)
    return
  }
  if (objective.deliveryId !== undefined && objective.deliveryId !== job.deliveryId) {
    return
  }
  const target = objective.target ?? job.target
  if (isBotMiotsuTarget(target)) {
    await ctx.block(job.connection, job.objectiveId, job.revision, BOT_REFUSAL, previous)
    return
  }
  if (target !== null && target !== undefined && target !== 'worktree') {
    await ctx.block(
      job.connection,
      job.objectiveId,
      job.revision,
      `Kairo cannot run the target "${target}" on this computer, so nothing was claimed. Choose a worktree target in Miotsu.`,
      previous
    )
    return
  }
  if (objective.executionTarget.requested === 'ci') {
    await ctx.block(
      job.connection,
      job.objectiveId,
      job.revision,
      'This objective requests the CI execution target. This Kairo version runs interactive work only, so nothing was claimed.',
      previous
    )
    return
  }

  const localRun = await ctx.ports.findRun(selection, job.objectiveId, objective.revision)
  if (objective.status === 'executing' || localRun?.started === true) {
    // A Blocked launch failure stays Blocked across a reconnect; it is not a healthy Running row.
    if (localRun !== null && previous?.stage !== 'blocked') {
      await ctx.put(job.connection, {
        objectiveId: job.objectiveId,
        revision: job.revision,
        stage: 'started',
        reason: null,
        branch: localMiotsuWorkBranch(localRun.branch),
        repoId: previous?.repoId ?? null,
        workspaceId: previous?.workspaceId ?? null,
        runId: localRun.runId,
        claimId: previous?.claimId ?? null
      })
    }
    return
  }
  if (objective.status === 'claimed' || objective.status === 'stale') {
    if (localRun !== null && !localRun.started) {
      await resumeObjectiveJob(ctx, job, localRun, previous, guard)
    }
    return
  }
  if (localRun !== null && localRun.started) {
    await ctx.block(
      job.connection,
      job.objectiveId,
      job.revision,
      'Kairo already holds a started Run for this revision, so it did not start a second one.',
      previous
    )
    return
  }
  const admitted = await admitObjectiveJob(ctx, job, settings, objective)
  if (!admitted.ok) {
    await ctx.block(job.connection, job.objectiveId, job.revision, admitted.reason, previous)
    return
  }
  if (!guard.isCurrent()) {
    return
  }
  await beginObjectiveJob(ctx, job, admitted.plan, previous, guard)
}
