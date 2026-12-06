import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MiotsuObjectiveRecord } from '../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuPushObjectiveFrame } from '../../../shared/miotsu/miotsu-push-types'
import { objectiveFixture } from '../execution/miotsu-objective-test-data'
import {
  createObjectiveTestContext,
  FakeObjectiveServer
} from '../execution/miotsu-objective-test-fixture'
import { MiotsuBuildEngine, type MiotsuBuildConnection } from './miotsu-build-engine'
import type {
  MiotsuBuildEnginePorts,
  MiotsuBuildLocalRepo,
  MiotsuBuildSettings
} from './miotsu-build-ports'
import {
  parseMiotsuRepositoryRef,
  resolveMiotsuBuildRepository
} from './miotsu-build-repository-map'
import { MiotsuBuildStore, miotsuBuildConnectionKey } from './miotsu-build-store'
import { createRootDispatch } from '../../runtime/orchestration/db/root-dispatch-test-fixture'

const exec = promisify(execFile)
const CONNECTION: MiotsuBuildConnection = {
  installationId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
  apiOrigin: 'https://miotsu.example.test',
  account: 'work'
}
const DELIVERY_ID = 'kairo-test-delivery'
const REPO_ID = 'repo-1'

const SETTINGS: MiotsuBuildSettings = {
  receiveBuilds: true,
  allowedRepoIds: [REPO_ID],
  mappings: [],
  branchPrefix: { branchPrefix: 'git-username', branchPrefixCustom: '' },
  implementationAgent: 'codex',
  reviewerAgent: 'opencode',
  disabledTuiAgents: [],
  agentCmdOverrides: {}
}

let cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.toReversed()) {
    await cleanup().catch(() => undefined)
  }
  cleanups = []
})

async function harness(
  options: {
    objective?: Partial<MiotsuObjectiveRecord>
    settings?: MiotsuBuildSettings
    start?: MiotsuBuildEnginePorts['start']
    preflightIssues?: MiotsuBuildEnginePorts['preflightIssues']
    advance?: MiotsuBuildEnginePorts['advance']
    dispatch?: (task: { issueId: number }) => Promise<
      | { ok: true; dispatchId: string }
      | {
          ok: false
          code: 'launch_failed' | 'not_admitted' | 'unsupported_capability'
          message: string
        }
    >
    storeDirectory?: string
    context?: Awaited<ReturnType<typeof createObjectiveTestContext>>
  } = {}
): Promise<{
  root: string
  repoPath: string
  store: MiotsuBuildStore
  engine: MiotsuBuildEngine
  context: Awaited<ReturnType<typeof createObjectiveTestContext>>
  dispatchTasks: readonly {
    issueId: number
    branch: string
    repository: string
    baseBranch: string
  }[]
  ports: MiotsuBuildEnginePorts
  settings: MiotsuBuildSettings
  worktrees: () => Promise<readonly { path: string; branch: string }[]>
  cleanup: () => Promise<void>
}> {
  const root = options.storeDirectory ?? (await mkdtemp(join(tmpdir(), 'kairo-miotsu-build-')))
  const repoPath = join(root, 'repo')
  const worktreeRoot = join(root, 'trees')
  await mkdir(repoPath, { recursive: true })
  await mkdir(worktreeRoot, { recursive: true })
  await exec('git', ['init', '-b', 'main'], { cwd: repoPath })
  await exec('git', ['config', 'user.email', 'build@example.test'], { cwd: repoPath })
  await exec('git', ['config', 'user.name', 'Build Test'], { cwd: repoPath })
  await writeFile(join(repoPath, 'README.md'), 'test\n')
  await exec('git', ['add', 'README.md'], { cwd: repoPath })
  await exec('git', ['commit', '-m', 'initial'], { cwd: repoPath })
  await exec('git', ['remote', 'add', 'origin', 'https://example.test/acme/miotsu.git'], {
    cwd: repoPath
  })

  const dispatchTasks: {
    issueId: number
    branch: string
    repository: string
    baseBranch: string
  }[] = []
  const fixture = objectiveFixture({
    target: 'worktree',
    deliveryId: DELIVERY_ID,
    ...options.objective
  })
  const objective =
    options.objective?.repositories === undefined
      ? {
          ...fixture,
          repositories: fixture.repositories.map((repository) => ({
            ...repository,
            webUrl: 'https://example.test/acme/miotsu'
          }))
        }
      : fixture
  const server = new FakeObjectiveServer(objective, true)
  const context =
    options.context ??
    (await createObjectiveTestContext({
      server,
      execution: {
        dispatch: async (task) => {
          dispatchTasks.push(task)
          if (options.dispatch !== undefined) {
            return options.dispatch(task)
          }
          const created = createRootDispatch(context.db, task.taskId, 'agent')
          return { ok: true as const, dispatchId: created.id }
        }
      }
    }))
  if (options.context === undefined) {
    cleanups.push(context.cleanup)
  }
  const settings = options.settings ?? SETTINGS
  const store = new MiotsuBuildStore({ baseDirectory: join(root, 'state') })
  const localRepo: MiotsuBuildLocalRepo = {
    repoId: REPO_ID,
    repoPath,
    gitUsername: 'dev',
    local: true
  }
  const ports: MiotsuBuildEnginePorts = {
    now: () => '2026-12-06T09:00:00.000Z',
    settings: () => settings,
    resolveRepository: async (input) => {
      const remote = (await exec('git', ['remote', 'get-url', 'origin'], { cwd: repoPath })).stdout
      const parsed = parseMiotsuRepositoryRef(remote)
      const resolved = resolveMiotsuBuildRepository({
        ...input,
        candidates: [
          {
            repoId: REPO_ID,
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
            workspaceId: `${REPO_ID}::${found.path}`,
            path: found.path,
            branch,
            repoId: REPO_ID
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
      const path = join(worktreeRoot, input.name)
      await exec('git', ['worktree', 'add', '-b', input.branch, path, input.baseBranch], {
        cwd: repoPath
      })
      return { workspaceId: `${REPO_ID}::${path}`, path, branch: input.branch, repoId: REPO_ID }
    },
    readObjective: async (selection, objectiveId) => {
      const read = await context.service.read({ ...selection, objective: objectiveId })
      return read.ok
        ? { ok: true, objective: read.objective, etagVersion: read.etagVersion }
        : { ok: false, message: read.error.message }
    },
    claim: async (input) => {
      const claimed = await context.service.claim({
        ...input.selection,
        objective: input.objectiveId,
        branch: input.branch,
        repository: input.repositoryRef,
        executionTarget: 'interactive'
      })
      return claimed.ok
        ? {
            ok: true,
            runId: claimed.association.runId,
            claimId: claimed.claimId,
            branch: claimed.association.branch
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
    stopRun: async (input) => {
      context.service.stopExecution({
        objective: input.objectiveId,
        runId: input.runId,
        reason: input.reason
      })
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
    checkAgents: async () => ({ ok: true }),
    onChanged: () => undefined
  }
  const engine = new MiotsuBuildEngine(store, ports)
  return {
    root,
    repoPath,
    store,
    engine,
    context,
    dispatchTasks,
    ports,
    settings,
    worktrees: () => listWorktrees(repoPath),
    cleanup: async () => {
      await rm(root, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}

function frame(overrides: Partial<MiotsuPushObjectiveFrame> = {}): MiotsuPushObjectiveFrame {
  return {
    type: 'objective',
    cursor: 'c-1',
    deliveryId: DELIVERY_ID,
    objectiveId: 'obj-01J0EXAMPLE',
    revision: 3,
    graphVersion: 'graph',
    status: 'available',
    target: 'worktree',
    repository: 'acme/miotsu',
    baseBranch: 'main',
    ...overrides
  }
}

async function listWorktrees(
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

describe('Miotsu build engine', () => {
  it('creates one worktree from the issue identifier and starts the Run without a prompt', async () => {
    const test = await harness()
    await test.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
    await test.engine.whenIdle()

    const trees = await test.worktrees()
    const created = trees.find((tree) => tree.branch === 'dev/mkt-42')
    expect(created).toBeDefined()
    expect(test.dispatchTasks).toHaveLength(1)
    expect(test.dispatchTasks[0]).toMatchObject({
      branch: 'dev/mkt-42',
      repository: 'acme/miotsu',
      baseBranch: 'main'
    })
    const run = test.context.db.getLatestMiotsuObjectiveRun(
      CONNECTION.installationId,
      CONNECTION.apiOrigin,
      CONNECTION.account,
      'obj-01J0EXAMPLE'
    )
    expect(run?.started).toBe(true)
    const statuses = await test.engine.statuses(CONNECTION)
    expect(statuses).toEqual([
      expect.objectContaining({
        objectiveId: 'obj-01J0EXAMPLE',
        phase: 'running',
        branch: 'dev/mkt-42'
      })
    ])
  })

  it('does not create a second worktree or Run for a duplicate frame or a restart', async () => {
    const test = await harness()
    await test.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
    await test.engine.whenIdle()
    const firstRun = test.context.db.getLatestMiotsuObjectiveRun(
      CONNECTION.installationId,
      CONNECTION.apiOrigin,
      CONNECTION.account,
      'obj-01J0EXAMPLE'
    )

    await test.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
    await test.engine.whenIdle()
    const restarted = new MiotsuBuildEngine(test.store, test.ports)
    await restarted.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
    await restarted.whenIdle()

    const trees = await test.worktrees()
    expect(trees.filter((tree) => tree.branch === 'dev/mkt-42')).toHaveLength(1)
    expect(test.dispatchTasks).toHaveLength(1)
    const latest = test.context.db.getLatestMiotsuObjectiveRun(
      CONNECTION.installationId,
      CONNECTION.apiOrigin,
      CONNECTION.account,
      'obj-01J0EXAMPLE'
    )
    expect(latest?.runId).toBe(firstRun?.runId)
  })

  it('finishes a claim that survived a crash without a second worktree or Run', async () => {
    const test = await harness({
      start: () => new Promise<never>(() => undefined)
    })
    await test.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
    await vi.waitFor(async () => {
      const record = await test.store.get(miotsuBuildConnectionKey(CONNECTION), 'obj-01J0EXAMPLE')
      expect(record?.stage).toBe('claimed')
    })

    const restarted = new MiotsuBuildEngine(test.store, {
      ...test.ports,
      start: async (input) => {
        const started = await test.context.service.start({
          ...input.selection,
          objective: input.objectiveId,
          runId: input.runId
        })
        return started.ok ? { ok: true } : { ok: false, message: started.error.message }
      }
    })
    await restarted.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
    await restarted.whenIdle()

    expect((await test.worktrees()).filter((tree) => tree.branch === 'dev/mkt-42')).toHaveLength(1)
    expect(test.dispatchTasks).toHaveLength(1)
    const record = await test.store.get(miotsuBuildConnectionKey(CONNECTION), 'obj-01J0EXAMPLE')
    expect(record?.stage).toBe('started')
  })

  it('releases a claim when start fails before work, so the objective stays available', async () => {
    const test = await harness({
      start: async () => ({ ok: false as const, message: 'The local agent is unavailable.' })
    })
    await test.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
    await test.engine.whenIdle()

    const read = await test.context.service.read({
      ...CONNECTION,
      objective: 'obj-01J0EXAMPLE'
    })
    expect(read.ok && read.objective.status).toBe('available')
    const statuses = await test.engine.statuses(CONNECTION)
    expect(statuses[0]).toMatchObject({ phase: 'blocked' })
    expect(statuses[0].reason).toContain('released')
    expect(statuses[0].workspaceId).not.toBeNull()
  })

  it('refuses a bot target before claiming and leaves the objective available', async () => {
    const test = await harness({
      objective: { target: 'bot:b-1' }
    })
    await test.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame({ target: 'bot:b-1' }))
    await test.engine.whenIdle()

    expect(test.dispatchTasks).toHaveLength(0)
    expect((await test.worktrees()).filter((tree) => tree.branch !== 'main')).toHaveLength(0)
    const claims = test.context.server.requests.filter(
      (request) => request.method === 'POST' && request.url.endsWith('/claims')
    )
    expect(claims).toHaveLength(0)
    const statuses = await test.engine.statuses(CONNECTION)
    expect(statuses[0]).toMatchObject({ phase: 'blocked' })
    expect(statuses[0].reason).toContain('bot')
    const read = await test.context.service.read({
      ...CONNECTION,
      objective: 'obj-01J0EXAMPLE'
    })
    expect(read.ok && read.objective.status).toBe('available')
  })

  it('stops the associated Run on a cancel frame', async () => {
    const test = await harness()
    await test.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
    await test.engine.whenIdle()
    const run = test.context.db.getLatestMiotsuObjectiveRun(
      CONNECTION.installationId,
      CONNECTION.apiOrigin,
      CONNECTION.account,
      'obj-01J0EXAMPLE'
    )
    await test.engine.enqueueFrame(CONNECTION, DELIVERY_ID, {
      type: 'cancel',
      cursor: 'c-2',
      objectiveId: 'obj-01J0EXAMPLE',
      revision: 3,
      cancelledAt: '2026-12-04T09:10:00.000Z'
    })
    await test.engine.whenIdle()

    const snapshot = test.context.service.executionSnapshot({
      objective: 'obj-01J0EXAMPLE',
      runId: run?.runId ?? ''
    })
    expect(snapshot?.control.cancelled).toBe(true)
    expect(await test.engine.statuses(CONNECTION)).toEqual([])
  })

  it('ignores a cancel frame for an older revision', async () => {
    const test = await harness({ objective: { revision: 4 } })
    await test.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame({ revision: 4 }))
    await test.engine.whenIdle()
    const run = test.context.db.getLatestMiotsuObjectiveRun(
      CONNECTION.installationId,
      CONNECTION.apiOrigin,
      CONNECTION.account,
      'obj-01J0EXAMPLE'
    )
    await test.engine.enqueueFrame(CONNECTION, DELIVERY_ID, {
      type: 'cancel',
      cursor: 'c-old',
      objectiveId: 'obj-01J0EXAMPLE',
      revision: 3,
      cancelledAt: '2026-12-04T09:10:00.000Z'
    })
    await test.engine.whenIdle()

    const snapshot = test.context.service.executionSnapshot({
      objective: 'obj-01J0EXAMPLE',
      runId: run?.runId ?? ''
    })
    expect(snapshot?.control.cancelled).toBe(false)
    const statuses = await test.engine.statuses(CONNECTION)
    expect(statuses[0]).toMatchObject({ revision: 4, phase: 'running' })
  })

  it('stops the live Run before a newer revision is stored', async () => {
    const test = await harness()
    await test.store.put({
      connectionKey: miotsuBuildConnectionKey(CONNECTION),
      objectiveId: 'obj-01J0EXAMPLE',
      revision: 3,
      stage: 'started',
      reason: null,
      branch: 'dev/mkt-42',
      repoId: REPO_ID,
      workspaceId: `${REPO_ID}::/tmp/old`,
      runId: 'run-old',
      claimId: 'claim-old',
      updatedAt: '2026-12-06T09:00:00.000Z'
    })
    const stopped: string[] = []
    const engine = new MiotsuBuildEngine(test.store, {
      ...test.ports,
      stopRun: async (input) => {
        stopped.push(input.runId)
      }
    })
    await engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame({ revision: 4 }))
    await engine.whenIdle()

    expect(stopped).toEqual(['run-old'])
    const record = await test.store.get(miotsuBuildConnectionKey(CONNECTION), 'obj-01J0EXAMPLE')
    expect(record).toMatchObject({ revision: 4, stage: 'waiting', runId: null })
  })

  it('keeps a newer row when an older job finishes late', async () => {
    const test = await harness()
    await test.store.put({
      connectionKey: miotsuBuildConnectionKey(CONNECTION),
      objectiveId: 'obj-01J0EXAMPLE',
      revision: 4,
      stage: 'waiting',
      reason: null,
      branch: null,
      repoId: null,
      workspaceId: null,
      runId: null,
      claimId: null,
      updatedAt: '2026-12-06T09:00:00.000Z'
    })
    await test.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame({ revision: 3 }))
    await test.engine.whenIdle()

    const record = await test.store.get(miotsuBuildConnectionKey(CONNECTION), 'obj-01J0EXAMPLE')
    expect(record?.revision).toBe(4)
  })

  it('never writes an older revision over a newer row', async () => {
    const test = await harness()
    const base = {
      connectionKey: miotsuBuildConnectionKey(CONNECTION),
      objectiveId: 'obj-01J0EXAMPLE',
      reason: null,
      branch: null,
      repoId: null,
      workspaceId: null,
      runId: null,
      claimId: null,
      updatedAt: '2026-12-06T09:00:00.000Z'
    }
    await test.store.put({ ...base, revision: 4, stage: 'waiting' })
    expect(await test.store.putIfCurrent({ ...base, revision: 3, stage: 'blocked' })).toBe(false)
    expect((await test.store.get(base.connectionKey, base.objectiveId))?.revision).toBe(4)
  })

  it('resumes a received record after a restart even if no frame replays', async () => {
    const test = await harness()
    await test.store.put({
      connectionKey: miotsuBuildConnectionKey(CONNECTION),
      objectiveId: 'obj-01J0EXAMPLE',
      revision: 3,
      stage: 'waiting',
      reason: null,
      branch: null,
      repoId: null,
      workspaceId: null,
      runId: null,
      claimId: null,
      updatedAt: '2026-12-06T09:00:00.000Z'
    })
    const restarted = new MiotsuBuildEngine(test.store, test.ports)
    restarted.resume(CONNECTION, DELIVERY_ID)
    await restarted.whenIdle()

    expect(test.dispatchTasks).toHaveLength(1)
    expect(await restarted.statuses(CONNECTION)).toEqual([
      expect.objectContaining({ objectiveId: 'obj-01J0EXAMPLE', phase: 'running' })
    ])
  })

  it('blocks before claiming when an issue cannot be read', async () => {
    const test = await harness({
      preflightIssues: async () => ({
        ok: false,
        message: 'issue unavailable: Miotsu did not return issue 42.'
      })
    })
    await test.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
    await test.engine.whenIdle()

    expect(test.dispatchTasks).toHaveLength(0)
    const claims = test.context.server.requests.filter(
      (request) => request.method === 'POST' && request.url.endsWith('/claims')
    )
    expect(claims).toHaveLength(0)
    const statuses = await test.engine.statuses(CONNECTION)
    expect(statuses[0]).toMatchObject({ phase: 'blocked' })
    expect(statuses[0].reason).toContain('issue unavailable')
    const read = await test.context.service.read({
      ...CONNECTION,
      objective: 'obj-01J0EXAMPLE'
    })
    expect(read.ok && read.objective.status).toBe('available')
  })

  it('records Blocked and does not fail the revision when the worker start is refused', async () => {
    const test = await harness({
      dispatch: async () => ({
        ok: false,
        code: 'launch_failed',
        message: 'worker-start refused the agent.'
      })
    })
    await test.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
    await test.engine.whenIdle()

    expect(test.dispatchTasks).toHaveLength(1)
    const statuses = await test.engine.statuses(CONNECTION)
    expect(statuses[0]).toMatchObject({ phase: 'blocked' })
    expect(statuses[0].reason).toContain('worker-start refused')
    const read = await test.context.service.read({
      ...CONNECTION,
      objective: 'obj-01J0EXAMPLE'
    })
    expect(read.ok && read.objective.status).toBe('executing')
  })

  it('blocks a configuration gap without claiming and retries after the setting is fixed', async () => {
    const blocked = await harness({ settings: { ...SETTINGS, allowedRepoIds: [] } })
    await blocked.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
    await blocked.engine.whenIdle()

    const claims = blocked.context.server.requests.filter(
      (request) => request.method === 'POST' && request.url.endsWith('/claims')
    )
    expect(claims).toHaveLength(0)
    const statuses = await blocked.engine.statuses(CONNECTION)
    expect(statuses[0]).toMatchObject({ phase: 'blocked' })
    expect(statuses[0].reason).toContain('Settings > Integrations > Miotsu')

    const fixedPorts: MiotsuBuildEnginePorts = {
      ...blocked.ports,
      settings: () => SETTINGS
    }
    const fixed = new MiotsuBuildEngine(blocked.store, fixedPorts)
    fixed.resume(CONNECTION, DELIVERY_ID)
    await fixed.whenIdle()
    expect(blocked.dispatchTasks).toHaveLength(1)
    expect((await fixed.statuses(CONNECTION))[0]).toMatchObject({ phase: 'running' })
  })

  it('blocks before claiming when the new workspace cannot prove its branch and base', async () => {
    const test = await harness()
    const guarded: MiotsuBuildEnginePorts = {
      ...test.ports,
      verifyWorkspace: async () => ({
        ok: false,
        message: 'The new workspace origin is unreachable.'
      })
    }
    const engine = new MiotsuBuildEngine(test.store, guarded)
    await engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
    await engine.whenIdle()

    const claims = test.context.server.requests.filter(
      (request) => request.method === 'POST' && request.url.endsWith('/claims')
    )
    expect(claims).toHaveLength(0)
    const statuses = await engine.statuses(CONNECTION)
    expect(statuses[0]).toMatchObject({ phase: 'blocked' })
    expect(statuses[0].reason).toContain('unreachable')
    const read = await test.context.service.read({
      ...CONNECTION,
      objective: 'obj-01J0EXAMPLE'
    })
    expect(read.ok && read.objective.status).toBe('available')
  })

  it('does not create a worktree when the checked origin is on another host', async () => {
    const test = await harness({
      objective: {
        repositories: [
          {
            repositoryRef: 'acme/miotsu',
            webUrl: 'https://github.com/acme/miotsu',
            baseBranch: 'main',
            allowedPaths: ['src/**'],
            issueIds: [42]
          }
        ]
      }
    })
    await test.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
    await test.engine.whenIdle()

    expect((await test.worktrees()).filter((tree) => tree.branch !== 'main')).toHaveLength(0)
    const claims = test.context.server.requests.filter(
      (request) => request.method === 'POST' && request.url.endsWith('/claims')
    )
    expect(claims).toHaveLength(0)
    expect((await test.engine.statuses(CONNECTION))[0]).toMatchObject({ phase: 'blocked' })
  })

  it('blocks when no enabled project has the repository remote', async () => {
    const test = await harness({
      objective: {
        repositories: [
          {
            repositoryRef: 'acme/unknown',
            webUrl: 'https://example.test/acme/unknown',
            baseBranch: 'main',
            allowedPaths: ['src/**'],
            issueIds: [42]
          }
        ]
      }
    })
    await test.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame({ repository: 'acme/unknown' }))
    await test.engine.whenIdle()

    const claims = test.context.server.requests.filter(
      (request) => request.method === 'POST' && request.url.endsWith('/claims')
    )
    expect(claims).toHaveLength(0)
    const statuses = await test.engine.statuses(CONNECTION)
    expect(statuses[0].reason).toContain('acme/unknown')
  })
})
