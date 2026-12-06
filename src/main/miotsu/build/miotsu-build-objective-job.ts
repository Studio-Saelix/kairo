import {
  isBotMiotsuTarget,
  isTerminalMiotsuObjectiveStatus
} from '../../../shared/miotsu/miotsu-build-types'
import type { MiotsuBuildRecord } from './miotsu-build-store'
import { miotsuBuildConnectionKey } from './miotsu-build-store'
import { admitObjectiveJob } from './miotsu-build-objective-admission'
import {
  beginObjectiveJob,
  recordRunningJob,
  resumeObjectiveJob
} from './miotsu-build-objective-run'
import type { MiotsuBuildEngineContext, ObjectiveJob } from './miotsu-build-objective-types'
import { selectionOf } from './miotsu-build-objective-values'

const BOT_REFUSAL =
  'This objective is addressed to a bot. Bot targets are not available in this Kairo version, so nothing was claimed. Choose a worktree target in Miotsu.'

/** The one engine entry point for an objective frame, a reset replay or a reconnect. */
export async function startObjectiveJob(
  ctx: MiotsuBuildEngineContext,
  job: ObjectiveJob
): Promise<void> {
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
  // A new revision never inherits the previous revision's branch or workspace.
  const previous: MiotsuBuildRecord | null =
    stored !== null && stored.revision === job.revision ? stored : null
  if (previous !== null) {
    if (
      previous.stage === 'started' ||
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
      await recordRunningJob(ctx, job, localRun, previous)
    }
    return
  }
  if (objective.status === 'claimed' || objective.status === 'stale') {
    if (localRun !== null && !localRun.started) {
      await resumeObjectiveJob(ctx, job, localRun, previous)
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
  await beginObjectiveJob(ctx, job, admitted.plan, previous)
}
