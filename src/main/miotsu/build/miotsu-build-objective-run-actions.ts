import { localMiotsuWorkBranch } from '../../../shared/miotsu/miotsu-objective-branch-scope'
import { redactMiotsuSecretText } from '../../../shared/miotsu/miotsu-secret-redaction'
import type { MiotsuBuildLocalRepo, MiotsuBuildWorkspace } from './miotsu-build-ports'
import type {
  MiotsuBuildEngineContext,
  ObjectiveJob,
  PreviousBuildRecord
} from './miotsu-build-objective-types'
import { selectionOf } from './miotsu-build-objective-values'

export async function ensureWorkspace(
  ctx: MiotsuBuildEngineContext,
  repo: MiotsuBuildLocalRepo,
  names: { seed: string; displayName: string },
  baseBranch: string,
  branch: string
): Promise<{ ok: true; workspace: MiotsuBuildWorkspace } | { ok: false; message: string }> {
  const existing = await ctx.ports.findWorkspaceByBranch(branch)
  if (existing !== null) {
    if (existing.repoId !== null && existing.repoId !== repo.repoId) {
      return {
        ok: false,
        message: `The branch ${branch} already belongs to another project. Kairo did not move or reuse it.`
      }
    }
    return { ok: true, workspace: existing }
  }
  try {
    return {
      ok: true,
      workspace: await ctx.ports.createWorkspace({
        repo,
        name: names.seed,
        displayName: names.displayName,
        baseBranch,
        branch
      })
    }
  } catch (error) {
    return {
      ok: false,
      message: redactMiotsuSecretText(
        `Kairo could not create the workspace for ${branch}: ${
          error instanceof Error ? error.message : String(error)
        } Nothing was claimed.`
      )
    }
  }
}

export function startRun(
  ctx: MiotsuBuildEngineContext,
  job: ObjectiveJob,
  runId: string
): Promise<{ ok: true } | { ok: false; message: string }> {
  return ctx.ports.start({
    selection: selectionOf(job.connection),
    objectiveId: job.objectiveId,
    runId
  })
}

export async function stopRun(
  ctx: MiotsuBuildEngineContext,
  job: ObjectiveJob,
  runId: string,
  reason: string
): Promise<void> {
  await ctx.ports
    .stopRun({
      selection: selectionOf(job.connection),
      objectiveId: job.objectiveId,
      runId,
      reason
    })
    .catch(() => undefined)
}

export async function advance(
  ctx: MiotsuBuildEngineContext,
  job: ObjectiveJob,
  runId: string,
  previous: Readonly<{
    repoId: string | null
    workspaceId: string | null
    claimId: string | null
    branch?: string | null
  }>
): Promise<void> {
  const advanced = await ctx.ports.advance({
    selection: selectionOf(job.connection),
    objectiveId: job.objectiveId,
    runId
  })
  if (!advanced.ok) {
    await ctx.put(job.connection, {
      objectiveId: job.objectiveId,
      revision: job.revision,
      stage: 'blocked',
      reason: advanced.message,
      branch:
        previous.branch === null || previous.branch === undefined
          ? null
          : localMiotsuWorkBranch(previous.branch),
      repoId: previous.repoId,
      workspaceId: previous.workspaceId,
      runId,
      claimId: previous.claimId
    })
  }
}

export async function releaseAndBlock(
  ctx: MiotsuBuildEngineContext,
  job: ObjectiveJob,
  runId: string,
  message: string,
  previous: PreviousBuildRecord
): Promise<void> {
  const released = await ctx.ports
    .release({
      selection: selectionOf(job.connection),
      objectiveId: job.objectiveId,
      runId,
      reason: message
    })
    .catch(() => ({ ok: false }))
  await ctx.block(
    job.connection,
    job.objectiveId,
    job.revision,
    released.ok
      ? `${message} The claim was released, so Miotsu can offer the objective again.`
      : `${message} Kairo could not release the claim; the objective may need a new revision in Miotsu.`,
    previous
  )
}

export async function markStarted(
  ctx: MiotsuBuildEngineContext,
  job: ObjectiveJob,
  runId: string,
  branch: string,
  previous: Readonly<{
    repoId: string | null
    workspaceId: string | null
    claimId: string | null
  }>
): Promise<void> {
  await ctx.put(job.connection, {
    objectiveId: job.objectiveId,
    revision: job.revision,
    stage: 'started',
    reason: null,
    branch,
    repoId: previous.repoId,
    workspaceId: previous.workspaceId,
    runId,
    claimId: previous.claimId
  })
}
