/* eslint-disable max-lines -- Why: admission, idempotency and cancel share one durable per-objective record; splitting the queue from the states would duplicate every guard. */
import type {
  MiotsuPushCancelFrame,
  MiotsuPushObjectiveFrame
} from '../../../shared/miotsu/miotsu-push-types'
import {
  isBotMiotsuTarget,
  isTerminalMiotsuObjectiveStatus
} from '../../../shared/miotsu/miotsu-build-types'
import { admitMiotsuObjective } from '../../../shared/miotsu/miotsu-objective-scope'
import { localMiotsuWorkBranch } from '../../../shared/miotsu/miotsu-objective-branch-scope'
import {
  getLinkedWorkItemWorkspaceName,
  slugifyForWorkspaceName
} from '../../../shared/workspace/naming/workspace-name'
import { computeValidatedBranchName } from '../../ipc/worktrees/creation/worktree-branch-name'
import { redactMiotsuSecretText } from '../../../shared/miotsu/miotsu-secret-redaction'
import type { MiotsuBuildStore, MiotsuBuildRecord, MiotsuBuildStage } from './miotsu-build-store'
import { miotsuBuildConnectionKey } from './miotsu-build-store'
import type {
  MiotsuBuildEnginePorts,
  MiotsuBuildLocalRepo,
  MiotsuBuildSelection,
  MiotsuBuildWorkspace
} from './miotsu-build-ports'
import type { MiotsuBuildStatus } from '../../../shared/miotsu/miotsu-build-types'

export type MiotsuBuildConnection = Readonly<{
  installationId: string
  apiOrigin: string
  account: string
}>

type ObjectiveJob = Readonly<{
  kind: 'objective'
  connection: MiotsuBuildConnection
  deliveryId: string
  objectiveId: string
  revision: number
  repository: string | null
  target: string | null
  resume: boolean
}>

type CancelJob = Readonly<{
  kind: 'cancel'
  connection: MiotsuBuildConnection
  objectiveId: string
  revision: number
}>

type BuildJob = ObjectiveJob | CancelJob

/**
 * Turns an objective frame addressed to this computer into a worktree, a claim and a started Run.
 * It admits and maps before claiming, releases instead of failing on a pre-start error, and never
 * creates a second workspace or Run for an objective, revision and execution reference. K4.
 */
export class MiotsuBuildEngine {
  private tail: Promise<void> = Promise.resolve()
  private readonly queued = new Set<string>()

  constructor(
    private readonly store: MiotsuBuildStore,
    private readonly ports: MiotsuBuildEnginePorts
  ) {}

  enqueueFrame(
    connection: MiotsuBuildConnection,
    deliveryId: string,
    frame: MiotsuPushObjectiveFrame | MiotsuPushCancelFrame
  ): void {
    if (frame.type === 'cancel') {
      this.schedule({
        kind: 'cancel',
        connection,
        objectiveId: frame.objectiveId,
        revision: frame.revision
      })
      return
    }
    this.enqueueObjective(connection, deliveryId, {
      objectiveId: frame.objectiveId,
      revision: frame.revision,
      repository: frame.repository ?? null,
      target: frame.target ?? null
    })
  }

  /** Reset replay and reconnect pass the same work as a live objective frame. */
  enqueueObjective(
    connection: MiotsuBuildConnection,
    deliveryId: string,
    objective: {
      objectiveId: string
      revision: number
      repository: string | null
      target: string | null
    }
  ): void {
    this.schedule({
      kind: 'objective',
      connection,
      deliveryId,
      objectiveId: objective.objectiveId,
      revision: objective.revision,
      repository: objective.repository,
      target: objective.target,
      resume: true
    })
  }

  /** Reconnect or a settings change retries records the engine could not start for a local reason. */
  resume(connection: MiotsuBuildConnection, deliveryId: string): void {
    this.tail = this.tail
      .then(async () => {
        const records = await this.store.recordsFor(miotsuBuildConnectionKey(connection))
        for (const record of records) {
          if (
            record.stage !== 'blocked' &&
            record.stage !== 'waiting' &&
            record.stage !== 'workspace' &&
            record.stage !== 'claimed'
          ) {
            continue
          }
          this.schedule({
            kind: 'objective',
            connection,
            deliveryId,
            objectiveId: record.objectiveId,
            revision: record.revision,
            repository: null,
            target: null,
            resume: true
          })
        }
      })
      .catch(() => undefined)
  }

  async whenIdle(): Promise<void> {
    for (;;) {
      const current = this.tail
      await current
      if (current === this.tail) {
        return
      }
    }
  }

  statuses(connection: MiotsuBuildConnection): Promise<readonly MiotsuBuildStatus[]> {
    return this.store.statuses(miotsuBuildConnectionKey(connection))
  }

  private schedule(job: BuildJob): void {
    const key =
      job.kind === 'cancel'
        ? `cancel\u0000${miotsuBuildConnectionKey(job.connection)}\u0000${job.objectiveId}`
        : `objective\u0000${miotsuBuildConnectionKey(job.connection)}\u0000${job.objectiveId}\u0000${job.revision}`
    if (this.queued.has(key)) {
      return
    }
    this.queued.add(key)
    this.tail = this.tail
      .then(async () => {
        this.queued.delete(key)
        await this.run(job)
      })
      .catch(() => {
        this.queued.delete(key)
      })
  }

  private async run(job: BuildJob): Promise<void> {
    try {
      if (job.kind === 'cancel') {
        await this.cancel(job.connection, job.objectiveId, job.revision)
        return
      }
      await this.startObjective(job)
    } catch (error) {
      const message = redactMiotsuSecretText(error instanceof Error ? error.message : String(error))
      await this.block(
        job.connection,
        job.objectiveId,
        job.kind === 'objective' ? job.revision : 0,
        `Kairo could not start this build: ${message}`,
        null
      )
    }
  }

  private async startObjective(job: ObjectiveJob): Promise<void> {
    const settings = this.ports.settings()
    if (!settings.receiveBuilds) {
      await this.block(
        job.connection,
        job.objectiveId,
        job.revision,
        'Receive builds from Miotsu is off on this computer. Turn it on in Settings > Integrations > Miotsu to start the next objective.',
        null
      )
      return
    }
    const stored = await this.store.get(miotsuBuildConnectionKey(job.connection), job.objectiveId)
    if (stored !== null && stored.revision > job.revision) {
      return
    }
    // A new revision never inherits the previous revision's branch or workspace.
    const previous = stored !== null && stored.revision === job.revision ? stored : null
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
      await this.block(
        job.connection,
        job.objectiveId,
        job.revision,
        'This objective is addressed to a bot. Bot targets are not available in this Kairo version, so nothing was claimed. Choose a worktree target in Miotsu.',
        previous
      )
      return
    }

    const selection = selectionOf(job.connection)
    const read = await this.ports.readObjective(selection, job.objectiveId)
    if (!read.ok) {
      await this.block(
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
      await this.finish(job.connection, job.objectiveId, job.revision, previous)
      return
    }
    if (objective.deliveryId !== undefined && objective.deliveryId !== job.deliveryId) {
      return
    }
    const target = objective.target ?? job.target
    if (isBotMiotsuTarget(target)) {
      await this.block(
        job.connection,
        job.objectiveId,
        job.revision,
        'This objective is addressed to a bot. Bot targets are not available in this Kairo version, so nothing was claimed. Choose a worktree target in Miotsu.',
        previous
      )
      return
    }
    if (target !== null && target !== undefined && target !== 'worktree') {
      await this.block(
        job.connection,
        job.objectiveId,
        job.revision,
        `Kairo cannot run the target "${target}" on this computer, so nothing was claimed. Choose a worktree target in Miotsu.`,
        previous
      )
      return
    }
    if (objective.executionTarget.requested === 'ci') {
      await this.block(
        job.connection,
        job.objectiveId,
        job.revision,
        'This objective requests the CI execution target. This Kairo version runs interactive work only, so nothing was claimed.',
        previous
      )
      return
    }

    const localRun = await this.ports.findRun(selection, job.objectiveId, objective.revision)
    if (objective.status === 'executing' || localRun?.started === true) {
      if (localRun === null) {
        return
      }
      await this.put(job.connection, {
        objectiveId: job.objectiveId,
        revision: objective.revision,
        stage: 'started',
        reason: null,
        branch: localRun.branch,
        repoId: previous?.repoId ?? null,
        workspaceId: previous?.workspaceId ?? null,
        runId: localRun.runId,
        claimId: previous?.claimId ?? null
      })
      return
    }
    if (objective.status === 'claimed' || objective.status === 'stale') {
      if (localRun === null) {
        return
      }
      if (localRun.started) {
        return
      }
      await this.put(job.connection, {
        objectiveId: job.objectiveId,
        revision: objective.revision,
        stage: 'claimed',
        reason: null,
        branch: localRun.branch,
        repoId: previous?.repoId ?? null,
        workspaceId: previous?.workspaceId ?? null,
        runId: localRun.runId,
        claimId: previous?.claimId ?? null
      })
      const resumed = await this.startRun(job, localRun.runId)
      if (resumed.ok) {
        await this.markStarted(job, localRun.runId, localRun.branch, {
          repoId: previous?.repoId ?? null,
          workspaceId: previous?.workspaceId ?? null,
          claimId: previous?.claimId ?? null
        })
        await this.advance(
          job,
          localRun.runId,
          previous ?? {
            repoId: null,
            workspaceId: null,
            claimId: null,
            branch: localRun.branch
          }
        )
      } else {
        await this.releaseAndBlock(job, localRun.runId, resumed.message, previous)
      }
      return
    }
    if (localRun !== null && localRun.started) {
      await this.block(
        job.connection,
        job.objectiveId,
        job.revision,
        'Kairo already holds a started Run for this revision, so it did not start a second one.',
        previous
      )
      return
    }

    const repositoryRef = job.repository ?? objective.repositories[0]?.repositoryRef ?? null
    if (repositoryRef === null) {
      await this.block(
        job.connection,
        job.objectiveId,
        job.revision,
        'The objective does not name a repository, so nothing was claimed.',
        previous
      )
      return
    }
    if (objective.repositories.length !== 1) {
      await this.block(
        job.connection,
        job.objectiveId,
        job.revision,
        'This objective covers more than one repository. This Kairo version runs one repository per objective, so nothing was claimed.',
        previous
      )
      return
    }
    const repository = objective.repositories.find(
      (entry) => normalizeRepository(entry.repositoryRef) === normalizeRepository(repositoryRef)
    )
    if (repository === undefined) {
      await this.block(
        job.connection,
        job.objectiveId,
        job.revision,
        `The objective names ${repositoryRef}, which is not in its repository mapping, so nothing was claimed.`,
        previous
      )
      return
    }
    const mapped = await this.ports.resolveRepository({
      repositoryRef: repository.repositoryRef,
      allowedRepoIds: settings.allowedRepoIds,
      mappings: settings.mappings
    })
    if (!mapped.ok || mapped.repo === undefined) {
      await this.block(
        job.connection,
        job.objectiveId,
        job.revision,
        mapped.ok
          ? `The project for ${repository.repositoryRef} is no longer in Kairo, so nothing was claimed.`
          : mapped.reason,
        previous
      )
      return
    }
    const names = workspaceNames(objective, repository.issueIds[0])
    const branch = localMiotsuWorkBranch(
      computeValidatedBranchName(
        names.seed,
        {
          branchPrefix: settings.branchPrefix.branchPrefix,
          branchPrefixCustom: settings.branchPrefix.branchPrefixCustom
        },
        mapped.repo.gitUsername
      )
    )
    const admission = admitMiotsuObjective(objective, 'interactive', {
      branch,
      repository: repository.repositoryRef
    })
    if (!admission.ok) {
      await this.block(
        job.connection,
        job.objectiveId,
        job.revision,
        `Kairo refused this objective: ${admission.message} Nothing was claimed.`,
        previous
      )
      return
    }
    const agents = await this.ports.checkAgents({
      settings,
      hasCodeWork: objective.requiredWork.some((entry) => entry.issueKind === 'code')
    })
    if (!agents.ok) {
      await this.block(
        job.connection,
        job.objectiveId,
        job.revision,
        `${agents.message} Nothing was claimed.`,
        previous
      )
      return
    }

    await this.put(job.connection, {
      objectiveId: job.objectiveId,
      revision: job.revision,
      stage: 'waiting',
      reason: null,
      branch,
      repoId: mapped.repo.repoId,
      workspaceId: previous?.workspaceId ?? null,
      runId: null,
      claimId: null
    })
    const workspace = await this.ensureWorkspace(mapped.repo, names, repository.baseBranch, branch)
    if (!workspace.ok) {
      await this.block(job.connection, job.objectiveId, job.revision, workspace.message, previous)
      return
    }
    await this.put(job.connection, {
      objectiveId: job.objectiveId,
      revision: job.revision,
      stage: 'workspace',
      reason: null,
      branch: localMiotsuWorkBranch(workspace.workspace.branch),
      repoId: mapped.repo.repoId,
      workspaceId: workspace.workspace.workspaceId,
      runId: null,
      claimId: null
    })
    const verified = await this.ports.verifyWorkspace({
      workspacePath: workspace.workspace.path,
      repositoryRef: repository.repositoryRef,
      branch: localMiotsuWorkBranch(workspace.workspace.branch),
      baseBranch: repository.baseBranch,
      allowedPaths: repository.allowedPaths ?? []
    })
    if (!verified.ok) {
      await this.block(
        job.connection,
        job.objectiveId,
        job.revision,
        `${verified.message} Nothing was claimed.`,
        {
          repoId: mapped.repo.repoId,
          workspaceId: workspace.workspace.workspaceId,
          branch: localMiotsuWorkBranch(workspace.workspace.branch),
          runId: null,
          claimId: null
        }
      )
      return
    }
    const claimed = await this.ports.claim({
      selection,
      objectiveId: job.objectiveId,
      branch: localMiotsuWorkBranch(workspace.workspace.branch),
      repositoryRef: repository.repositoryRef
    })
    if (!claimed.ok) {
      await this.block(job.connection, job.objectiveId, job.revision, claimed.message, previous)
      return
    }
    await this.put(job.connection, {
      objectiveId: job.objectiveId,
      revision: job.revision,
      stage: 'claimed',
      reason: null,
      branch: localMiotsuWorkBranch(claimed.branch),
      repoId: mapped.repo.repoId,
      workspaceId: workspace.workspace.workspaceId,
      runId: claimed.runId,
      claimId: claimed.claimId
    })
    const started = await this.startRun(job, claimed.runId)
    if (!started.ok) {
      await this.releaseAndBlock(job, claimed.runId, started.message, previous)
      return
    }
    await this.markStarted(job, claimed.runId, localMiotsuWorkBranch(claimed.branch), {
      repoId: mapped.repo.repoId,
      workspaceId: workspace.workspace.workspaceId,
      claimId: claimed.claimId
    })
    await this.advance(job, claimed.runId, {
      repoId: mapped.repo.repoId,
      workspaceId: workspace.workspace.workspaceId,
      claimId: claimed.claimId,
      branch: claimed.branch
    })
  }

  private async ensureWorkspace(
    repo: MiotsuBuildLocalRepo,
    names: { seed: string; displayName: string },
    baseBranch: string,
    branch: string
  ): Promise<{ ok: true; workspace: MiotsuBuildWorkspace } | { ok: false; message: string }> {
    const existing = await this.ports.findWorkspaceByBranch(branch)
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
        workspace: await this.ports.createWorkspace({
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

  private startRun(
    job: ObjectiveJob,
    runId: string
  ): Promise<{ ok: true } | { ok: false; message: string }> {
    return this.ports.start({
      selection: selectionOf(job.connection),
      objectiveId: job.objectiveId,
      runId
    })
  }

  private async advance(
    job: ObjectiveJob,
    runId: string,
    previous: Readonly<{
      repoId: string | null
      workspaceId: string | null
      claimId: string | null
      branch?: string | null
      runId?: string | null
    }>
  ): Promise<void> {
    const advanced = await this.ports.advance({
      selection: selectionOf(job.connection),
      objectiveId: job.objectiveId,
      runId
    })
    if (!advanced.ok) {
      await this.put(job.connection, {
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

  private async releaseAndBlock(
    job: ObjectiveJob,
    runId: string,
    message: string,
    previous: MiotsuBuildRecord | null
  ): Promise<void> {
    const released = await this.ports
      .release({
        selection: selectionOf(job.connection),
        objectiveId: job.objectiveId,
        runId,
        reason: message
      })
      .catch(() => ({ ok: false }))
    await this.block(
      job.connection,
      job.objectiveId,
      job.revision,
      released.ok
        ? `${message} The claim was released, so Miotsu can offer the objective again.`
        : `${message} Kairo could not release the claim; the objective may need a new revision in Miotsu.`,
      previous
    )
  }

  private async markStarted(
    job: ObjectiveJob,
    runId: string,
    branch: string,
    previous: Readonly<{
      repoId: string | null
      workspaceId: string | null
      claimId: string | null
    }>
  ): Promise<void> {
    await this.put(job.connection, {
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

  private async cancel(
    connection: MiotsuBuildConnection,
    objectiveId: string,
    revision: number
  ): Promise<void> {
    const record = await this.store.get(miotsuBuildConnectionKey(connection), objectiveId)
    if (record?.stage === 'cancelled') {
      return
    }
    const selection = selectionOf(connection)
    const run =
      record?.runId !== null && record?.runId !== undefined
        ? {
            runId: record.runId,
            branch: record.branch ?? '',
            repository: '',
            baseBranch: '',
            started: true
          }
        : await this.ports.findRun(selection, objectiveId, revision)
    if (run !== null && run.runId.length > 0) {
      await this.ports
        .stopRun({
          selection,
          objectiveId,
          runId: run.runId,
          reason: 'Miotsu cancelled this objective.'
        })
        .catch(() => undefined)
    }
    await this.put(connection, {
      objectiveId,
      revision: record?.revision ?? revision,
      stage: 'cancelled',
      reason: null,
      branch: record?.branch ?? null,
      repoId: record?.repoId ?? null,
      workspaceId: record?.workspaceId ?? null,
      runId: record?.runId ?? null,
      claimId: record?.claimId ?? null
    })
  }

  private async block(
    connection: MiotsuBuildConnection,
    objectiveId: string,
    revision: number,
    reason: string,
    previous: Readonly<{
      branch?: string | null
      repoId?: string | null
      workspaceId?: string | null
      runId?: string | null
      claimId?: string | null
    }> | null
  ): Promise<void> {
    await this.put(connection, {
      objectiveId,
      revision,
      stage: 'blocked',
      reason,
      branch: previous?.branch ?? null,
      repoId: previous?.repoId ?? null,
      workspaceId: previous?.workspaceId ?? null,
      runId: previous?.runId ?? null,
      claimId: previous?.claimId ?? null
    })
  }

  private async finish(
    connection: MiotsuBuildConnection,
    objectiveId: string,
    revision: number,
    previous: MiotsuBuildRecord | null
  ): Promise<void> {
    await this.put(connection, {
      objectiveId,
      revision,
      stage: 'done',
      reason: null,
      branch: previous?.branch ?? null,
      repoId: previous?.repoId ?? null,
      workspaceId: previous?.workspaceId ?? null,
      runId: previous?.runId ?? null,
      claimId: previous?.claimId ?? null
    })
  }

  private async put(
    connection: MiotsuBuildConnection,
    record: Omit<MiotsuBuildRecord, 'connectionKey' | 'updatedAt'>
  ): Promise<void> {
    await this.store.put({
      ...record,
      connectionKey: miotsuBuildConnectionKey(connection),
      updatedAt: this.ports.now()
    })
    this.ports.onChanged()
  }
}

function selectionOf(connection: MiotsuBuildConnection): MiotsuBuildSelection {
  return {
    installationId: connection.installationId,
    apiOrigin: connection.apiOrigin,
    account: connection.account
  }
}

function normalizeRepository(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.git$/i, '')
}

function workspaceNames(
  objective: Parameters<typeof admitMiotsuObjective>[0],
  issueId: number | undefined
): { seed: string; displayName: string } {
  const node =
    issueId === undefined
      ? undefined
      : objective.document.nodes.find((entry) => entry.issueId === issueId)
  const target =
    issueId === undefined
      ? undefined
      : objective.document.targets.find((entry) => entry.issueId === issueId)
  const identifier = node?.identifier ?? target?.identifier ?? `issue-${issueId ?? 0}`
  const seed = slugifyForWorkspaceName(identifier) || `issue-${issueId ?? 0}`
  const named = getLinkedWorkItemWorkspaceName({
    type: 'issue',
    number: 0,
    title: node?.title ?? objective.desiredOutcome,
    provider: 'miotsu',
    miotsuIdentifier: identifier
  })
  return {
    seed,
    displayName: named?.displayName ?? identifier
  }
}

/** The stage names are internal; the store turns them into Waiting/Starting/Running/Blocked. */
export type { MiotsuBuildStage }
