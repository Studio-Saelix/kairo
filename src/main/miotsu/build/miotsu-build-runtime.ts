import { applicationHomePath } from '../../../shared/app-lifecycle/identity/application-home'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import { localMiotsuWorkBranch } from '../../../shared/miotsu/miotsu-objective-branch-scope'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { Store } from '../../persistence/loading-store/store'
import { getMiotsuObjectiveService } from '../execution/miotsu-objective-scheduler'
import { MiotsuBuildEngine } from './miotsu-build-engine'
import type { MiotsuBuildEnginePorts } from './miotsu-build-ports'
import { resolveMiotsuBuildRepository } from './miotsu-build-repository-map'
import {
  buildSettings,
  checkAgents,
  localRunOf,
  preflightObjectiveIssues,
  repositoryCandidates,
  verifyWorkspace
} from './miotsu-build-runtime-helpers'
import { MiotsuBuildStore } from './miotsu-build-store'
import { MiotsuJobMailboxStore } from './miotsu-job-mailbox-store'

export type MiotsuBuildRuntimeDeps = Readonly<{
  runtime: OrcaRuntimeService
  store: Pick<Store, 'getSettings'>
  onChanged: () => void
}>

/** The real build engine: orchestration worker placement, worktree.create and the objective service. */
export function createMiotsuBuildEngine(deps: MiotsuBuildRuntimeDeps): MiotsuBuildEngine {
  const { runtime } = deps
  const db = runtime.getOrchestrationDb()
  const service = () => getMiotsuObjectiveService(db, runtime)
  const ports: MiotsuBuildEnginePorts = {
    now: () => new Date().toISOString(),
    settings: () => buildSettings(deps.store),
    resolveRepository: async (input) => {
      const candidates = await repositoryCandidates(runtime, [
        ...input.allowedRepoIds,
        ...input.mappings.map((entry) => entry.repoId)
      ])
      const resolved = resolveMiotsuBuildRepository({
        ...input,
        candidates: candidates.map(({ repoId, origin, local }) => ({ repoId, origin, local }))
      })
      if (!resolved.ok) {
        return resolved
      }
      const repo = candidates.find((entry) => entry.repoId === resolved.repoId)?.repo
      return repo === undefined ? resolved : { ...resolved, repo }
    },
    findWorkspaceByBranch: async (branch) => {
      try {
        const listed = await runtime.listWorkspaceReferences(`branch:${branch}`)
        return {
          workspaceId: listed.worktree.id,
          path: listed.worktree.path,
          branch: localMiotsuWorkBranch(listed.worktree.branch ?? branch),
          repoId: getRepoIdFromWorktreeId(listed.worktree.id)
        }
      } catch {
        return null
      }
    },
    createWorkspace: async (input) => {
      const result = await runtime.createManagedWorktree({
        repoSelector: input.repo.repoId,
        name: input.name,
        nameWasGenerated: false,
        displayName: input.displayName,
        baseBranch: input.baseBranch,
        branchNameOverride: input.branch,
        branchIntent: 'create-exact',
        setupDecision: 'inherit',
        activate: false
      })
      return {
        workspaceId: result.worktree.id,
        path: result.worktree.path,
        branch: localMiotsuWorkBranch(result.worktree.branch ?? input.branch),
        repoId: input.repo.repoId
      }
    },
    verifyWorkspace: (input) => verifyWorkspace(input),
    preflightIssues: async (input) => {
      const result = await service().read({
        ...input.selection,
        objective: input.objectiveId
      })
      if (!result.ok) {
        return { ok: false, message: result.error.message }
      }
      return preflightObjectiveIssues(input.selection, input.issueIds)
    },
    readObjective: async (selection, objectiveId) => {
      const result = await service().read({
        ...selection,
        objective: objectiveId
      })
      return result.ok
        ? { ok: true, objective: result.objective, etagVersion: result.etagVersion }
        : { ok: false, message: result.error.message }
    },
    claim: async (input) => {
      const result = await service().claim({
        ...input.selection,
        objective: input.objectiveId,
        branch: input.branch,
        repository: input.repositoryRef,
        executionTarget: 'interactive'
      })
      return result.ok
        ? {
            ok: true,
            runId: result.association.runId,
            claimId: result.claimId,
            branch: result.association.branch,
            revision: result.association.revision,
            graphVersion: result.association.graphVersion
          }
        : { ok: false, message: result.error.message }
    },
    start: async (input) => {
      const result = await service().start({
        ...input.selection,
        objective: input.objectiveId,
        runId: input.runId
      })
      return result.ok ? { ok: true } : { ok: false, message: result.error.message }
    },
    advance: async (input) => {
      const association = db.getMiotsuObjectiveRunByRunId(input.runId)
      if (association === null || association.objectiveId !== input.objectiveId) {
        return { ok: false, message: 'The started Run is not in the local orchestration store.' }
      }
      const read = await service().read({
        ...input.selection,
        objective: input.objectiveId
      })
      if (!read.ok) {
        return { ok: false, message: read.error.message }
      }
      const advanced = await service().executor.advance(association, read.objective)
      if (!advanced.ok) {
        return {
          ok: false,
          message: 'Kairo could not start the objective workers; the Run is held.'
        }
      }
      return advanced.dispatchFailure === null
        ? { ok: true }
        : { ok: false, message: advanced.dispatchFailure }
    },
    release: async (input) => {
      const result = await service().release({
        ...input.selection,
        objective: input.objectiveId,
        runId: input.runId,
        reason: input.reason
      })
      return result.ok ? { ok: true } : { ok: false, message: result.error.message }
    },
    fenceRun: async (input) => {
      service().fenceExecution({
        objective: input.objectiveId,
        runId: input.runId,
        reason: input.reason
      })
    },
    stopRun: async (input) => {
      await service().stopExecution({
        objective: input.objectiveId,
        runId: input.runId,
        reason: input.reason
      })
    },
    findRun: async (selection, objectiveId, revision) =>
      localRunOf(
        db.getMiotsuObjectiveRun({
          installationId: selection.installationId,
          apiOrigin: selection.apiOrigin,
          account: selection.account,
          objectiveId,
          revision
        })
      ),
    checkAgents: async (input) => checkAgents(input.settings, input.hasCodeWork),
    onChanged: deps.onChanged
  }
  const baseDirectory = applicationHomePath()
  const engine = new MiotsuBuildEngine(
    new MiotsuBuildStore({ baseDirectory }),
    ports,
    new MiotsuJobMailboxStore({ baseDirectory })
  )
  service().advanceRouter = async (association) => {
    engine.submitAdvance(
      {
        installationId: association.installationId,
        apiOrigin: association.apiOrigin,
        account: association.account
      },
      association.objectiveId,
      association.revision,
      association.runId
    )
  }
  return engine
}
