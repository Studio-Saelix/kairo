import { miotsuBuildConnectionKey } from './miotsu-build-store'
import type {
  MiotsuBuildConnection,
  MiotsuBuildEngineContext
} from './miotsu-build-objective-types'
import { selectionOf } from './miotsu-build-objective-values'

export async function markObjectiveReceived(
  ctx: MiotsuBuildEngineContext,
  connection: MiotsuBuildConnection,
  objectiveId: string,
  revision: number
): Promise<void> {
  const existing = await ctx.store.get(miotsuBuildConnectionKey(connection), objectiveId)
  if (existing !== null && existing.revision > revision) {
    return
  }
  if (
    existing !== null &&
    existing.revision < revision &&
    (existing.stage === 'started' || existing.stage === 'workspace' || existing.stage === 'claimed')
  ) {
    // The live Run must stop before its worktree can serve a newer revision.
    if (existing.runId !== null) {
      try {
        await ctx.ports.stopRun({
          selection: selectionOf(connection),
          objectiveId,
          runId: existing.runId,
          reason: `A newer objective revision ${revision} arrived; this Run stopped.`
        })
      } catch (error) {
        await ctx.put(connection, {
          objectiveId,
          revision,
          stage: 'stopping',
          reason: `stopping: ${error instanceof Error ? error.message : String(error)}`,
          branch: existing.branch,
          repoId: existing.repoId,
          workspaceId: existing.workspaceId,
          runId: existing.runId,
          claimId: existing.claimId
        })
        return
      }
    }
  }
  if (
    existing !== null &&
    existing.revision === revision &&
    (existing.stage === 'started' ||
      existing.stage === 'cancelled' ||
      existing.stage === 'done' ||
      existing.stage === 'workspace' ||
      existing.stage === 'claimed')
  ) {
    return
  }
  await ctx.put(connection, {
    objectiveId,
    revision,
    stage: 'waiting',
    reason: null,
    branch: existing?.branch ?? null,
    repoId: existing?.repoId ?? null,
    workspaceId: existing?.workspaceId ?? null,
    runId: existing !== null && existing.revision === revision ? existing.runId : null,
    claimId: existing !== null && existing.revision === revision ? existing.claimId : null
  })
}
