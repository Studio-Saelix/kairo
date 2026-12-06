import { localMiotsuWorkBranch } from '../../../shared/miotsu/miotsu-objective-branch-scope'
import { redactMiotsuSecretText } from '../../../shared/miotsu/miotsu-secret-redaction'
import type {
  MiotsuBuildLocalRepo,
  MiotsuBuildRun,
  MiotsuBuildWorkspace
} from './miotsu-build-ports'
import type {
  MiotsuBuildEngineContext,
  ObjectiveBuildPlan,
  ObjectiveJob,
  PreviousBuildRecord
} from './miotsu-build-objective-types'
import { selectionOf } from './miotsu-build-objective-values'

/** Creates or reuses the work branch, proves the environment, then claims and starts. */
export async function beginObjectiveJob(
  ctx: MiotsuBuildEngineContext,
  job: ObjectiveJob,
  plan: ObjectiveBuildPlan,
  previous: PreviousBuildRecord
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
  await markStarted(ctx, job, claimed.runId, claimedBranch, carried)
  await advance(ctx, job, claimed.runId, carried)
}

/** A claim or Run that survived a crash continues without a second workspace or Run. */
export async function resumeObjectiveJob(
  ctx: MiotsuBuildEngineContext,
  job: ObjectiveJob,
  run: MiotsuBuildRun,
  previous: PreviousBuildRecord
): Promise<void> {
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

async function ensureWorkspace(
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

function startRun(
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

async function advance(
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

async function releaseAndBlock(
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

async function markStarted(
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
