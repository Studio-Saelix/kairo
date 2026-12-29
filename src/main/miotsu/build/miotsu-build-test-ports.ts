import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type {
  MiotsuBuildEnginePorts,
  MiotsuBuildLocalRepo,
  MiotsuBuildSettings
} from './miotsu-build-ports'
import { composeWorktreeId } from '../../../shared/worktree/id'
import type { createObjectiveTestContext } from '../execution/miotsu-objective-test-fixture'

type ObjectiveTestContext = Awaited<ReturnType<typeof createObjectiveTestContext>>
import {
  parseMiotsuRepositoryRef,
  resolveMiotsuBuildRepository
} from './miotsu-build-repository-map'

const exec = promisify(execFile)

type TestPortsInput = {
  context: ObjectiveTestContext
  options: {
    start?: MiotsuBuildEnginePorts['start']
    preflightIssues?: MiotsuBuildEnginePorts['preflightIssues']
    advance?: MiotsuBuildEnginePorts['advance']
    beforeCreateWorkspace?: () => Promise<void>
    onClaim?: () => Promise<void>
  }
  repoPath: string
  worktreeRoot: string
  localRepo: MiotsuBuildLocalRepo
  settings: MiotsuBuildSettings
}

export function createTestPorts(input: TestPortsInput): MiotsuBuildEnginePorts {
  const { context, options, repoPath, worktreeRoot, localRepo, settings } = input
  return {
    now: () => '2026-12-06T09:00:00.000Z',
    settings: () => settings,
    resolveRepository: async (input) => {
      const remote = (await exec('git', ['remote', 'get-url', 'origin'], { cwd: repoPath })).stdout
      const parsed = parseMiotsuRepositoryRef(remote)
      const resolved = resolveMiotsuBuildRepository({
        ...input,
        candidates: [
          {
            repoId: localRepo.repoId,
            origin:
              parsed === null || parsed.host === null
                ? null
                : { host: parsed.host, path: parsed.path },
            local: true
          }
        ]
      })
      return resolved.ok ? { ...resolved, repo: localRepo } : resolved
    },
    preflightIssues: options.preflightIssues ?? (async () => ({ ok: true })),
    findWorkspaceByBranch: async (branch) => {
      const found = (await listWorktrees(repoPath)).find((entry) => entry.branch === branch)
      return found === undefined
        ? null
        : {
            workspaceId: composeWorktreeId(localRepo.repoId, found.path),
            path: found.path,
            branch,
            repoId: localRepo.repoId
          }
    },
    verifyWorkspace: async (input) => {
      try {
        const remote = (
          await exec('git', ['remote', 'get-url', 'origin'], { cwd: input.workspacePath })
        ).stdout
        const parsed = parseMiotsuRepositoryRef(remote)
        if (
          parsed === null ||
          parsed.host !== input.origin.host ||
          parsed.path !== input.origin.path
        ) {
          return { ok: false, message: 'workspace origin changed' }
        }
        const branch = (
          await exec('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: input.workspacePath })
        ).stdout.trim()
        if (branch !== input.branch) {
          return { ok: false, message: `workspace on ${branch}` }
        }
        await exec('git', ['rev-parse', '--verify', `${input.baseBranch}^{commit}`], {
          cwd: input.workspacePath
        })
        return { ok: true }
      } catch (error) {
        return { ok: false, message: String(error) }
      }
    },
    createWorkspace: async (input) => {
      await options.beforeCreateWorkspace?.()
      const path = join(worktreeRoot, input.name)
      await exec('git', ['worktree', 'add', '-b', input.branch, path, input.baseBranch], {
        cwd: repoPath
      })
      return {
        workspaceId: composeWorktreeId(localRepo.repoId, path),
        path,
        branch: input.branch,
        repoId: localRepo.repoId
      }
    },
    readObjective: async (selection, objectiveId) => {
      const read = await context.service.read({ ...selection, objective: objectiveId })
      return read.ok
        ? { ok: true, objective: read.objective, etagVersion: read.etagVersion }
        : { ok: false, message: read.error.message }
    },
    claim: async (input) => {
      await options.onClaim?.()
      const claimed = await context.service.claim({
        ...input.selection,
        objective: input.objectiveId,
        branch: input.branch,
        repository: input.repositoryRef,
        executionTarget: 'interactive',
        expectedRevision: input.expectedRevision,
        expectedGraphVersion: input.expectedGraphVersion
      })
      return claimed.ok
        ? {
            ok: true,
            runId: claimed.association.runId,
            claimId: claimed.claimId,
            branch: claimed.association.branch,
            revision: claimed.association.revision,
            graphVersion: claimed.association.graphVersion
          }
        : { ok: false, message: claimed.error.message }
    },
    start:
      options.start ??
      (async (input) => {
        const started = await context.service.start({
          ...input.selection,
          objective: input.objectiveId,
          runId: input.runId
        })
        return started.ok ? { ok: true } : { ok: false, message: started.error.message }
      }),
    advance:
      options.advance ??
      (async (input) => {
        const read = await context.service.read({
          ...input.selection,
          objective: input.objectiveId
        })
        if (!read.ok) {
          return { ok: false, message: read.error.message }
        }
        const association = context.db.getMiotsuObjectiveRunByRunId(input.runId)
        if (association === null) {
          return { ok: false, message: 'missing run' }
        }
        const advanced = await context.service.executor.advance(association, read.objective)
        if (!advanced.ok) {
          return { ok: false, message: 'advance failed' }
        }
        return advanced.dispatchFailure === null
          ? { ok: true }
          : { ok: false, message: advanced.dispatchFailure }
      }),
    release: async (input) => {
      const released = await context.service.release({
        ...input.selection,
        objective: input.objectiveId,
        runId: input.runId,
        reason: input.reason
      })
      return released.ok ? { ok: true } : { ok: false, message: released.error.message }
    },
    fenceRun: async (input) => {
      context.service.fenceExecution({
        objective: input.objectiveId,
        runId: input.runId,
        reason: input.reason
      })
    },
    stopRun: async (input) => {
      context.service.fenceExecution({
        objective: input.objectiveId,
        runId: input.runId,
        reason: input.reason
      })
      const association = context.db.getMiotsuObjectiveRunByRunId(input.runId)
      if (association === null) {
        return
      }
      for (const binding of context.db.listMiotsuObjectiveIssueBindings({
        installationId: association.installationId,
        apiOrigin: association.apiOrigin,
        account: association.account,
        objectiveId: association.objectiveId,
        revision: association.revision
      })) {
        if (binding.dispatchId !== null && !binding.dispatchId.startsWith('pending:')) {
          context.db.workerAbandonment.abandonWorkerDispatch(binding.dispatchId, input.reason)
        }
      }
    },
    findRun: async (selection, objectiveId, revision) => {
      const run = context.db.getMiotsuObjectiveRun({
        installationId: selection.installationId,
        apiOrigin: selection.apiOrigin,
        account: selection.account,
        objectiveId,
        revision
      })
      return run === null
        ? null
        : {
            runId: run.runId,
            branch: run.branch,
            repository: run.repository,
            baseBranch: run.baseBranch,
            started: run.started
          }
    },
    setAdvanceRouter: (router) => {
      context.service.advanceRouter = router
    },
    checkAgents: async () => ({ ok: true }),
    onChanged: () => undefined
  }
}

export async function listWorktrees(
  repoPath: string
): Promise<readonly { path: string; branch: string }[]> {
  const out = (await exec('git', ['worktree', 'list', '--porcelain'], { cwd: repoPath })).stdout
  return out
    .split(/\n\n+/)
    .map((block) => {
      const path = /^worktree (.+)$/m.exec(block)?.[1] ?? ''
      const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? ''
      return { path, branch }
    })
    .filter((entry) => entry.path.length > 0)
}
