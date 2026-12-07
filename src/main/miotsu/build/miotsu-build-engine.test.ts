import { afterEach, describe, expect, it, vi } from 'vitest'
import { MiotsuBuildEngine } from './miotsu-build-engine'
import type { MiotsuBuildStore } from './miotsu-build-store'
import { miotsuBuildConnectionKey } from './miotsu-build-store'
import type { MiotsuBuildEnginePorts } from './miotsu-build-ports'
import {
  CONNECTION,
  DELIVERY_ID,
  REPO_ID,
  SETTINGS,
  createBuildHarness,
  frame
} from './miotsu-build-test-harness'

type HarnessOptions = Parameters<typeof createBuildHarness>[0]
let cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.toReversed()) {
    await cleanup().catch(() => undefined)
  }
  cleanups = []
})

async function harness(options: HarnessOptions = {}) {
  const created = await createBuildHarness(options)
  cleanups.push(created.cleanup)
  return created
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
    const restarted = new MiotsuBuildEngine(test.store, test.ports, test.mailbox)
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

    const restarted = new MiotsuBuildEngine(
      test.store,
      {
        ...test.ports,
        start: async (input) => {
          const started = await test.context.service.start({
            ...input.selection,
            objective: input.objectiveId,
            runId: input.runId
          })
          return started.ok ? { ok: true } : { ok: false, message: started.error.message }
        }
      },
      test.mailbox
    )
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

  it('refuses a forward-claimed revision whose target changed to a bot', async () => {
    let enter!: () => void
    let release!: () => void
    const entered = new Promise<void>((resolve) => {
      enter = resolve
    })
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const test = await harness({
      onClaim: async () => {
        enter()
        await gate
      }
    })
    const pending = test.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
    await entered
    test.context.server.objective = {
      ...test.context.server.objective,
      revision: 4,
      version: 104,
      status: 'available',
      claims: [],
      target: 'bot:helper-1'
    }
    release()
    await pending
    await test.engine.whenIdle()
    const record = await test.store.get(miotsuBuildConnectionKey(CONNECTION), 'obj-01J0EXAMPLE')
    expect(record?.revision).toBe(4)
    expect(record?.stage).toBe('blocked')
    expect(record?.reason ?? '').toContain('bot')
    expect(test.dispatchTasks).toHaveLength(0)
    expect(
      test.context.db
        .listActiveMiotsuObjectiveRuns()
        .some((run) => run.revision === 4 && run.started)
    ).toBe(false)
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

  it('shows stopping and stays retryable when a cancel cannot prove the worker stopped', async () => {
    const test = await harness()
    await test.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
    await test.engine.whenIdle()
    test.ports.stopRun = async () => {
      throw new Error('the worker process is still alive')
    }

    await test.engine.enqueueFrame(CONNECTION, DELIVERY_ID, {
      type: 'cancel',
      cursor: 'c-2',
      objectiveId: 'obj-01J0EXAMPLE',
      revision: 3,
      cancelledAt: '2026-12-07T09:10:00.000Z'
    })
    await test.engine.whenIdle()

    const record = await test.store.get(miotsuBuildConnectionKey(CONNECTION), 'obj-01J0EXAMPLE')
    expect(record?.stage).toBe('stopping')
    expect(record?.reason).toContain('stopping:')
    expect(record?.reason).toContain('still alive')
    expect(await test.engine.statuses(CONNECTION)).toMatchObject([{ phase: 'stopping' }])

    test.ports.stopRun = async () => undefined
    await test.engine.enqueueFrame(CONNECTION, DELIVERY_ID, {
      type: 'cancel',
      cursor: 'c-3',
      objectiveId: 'obj-01J0EXAMPLE',
      revision: 3,
      cancelledAt: '2026-12-07T09:11:00.000Z'
    })
    await test.engine.whenIdle()

    expect(
      await test.store.get(miotsuBuildConnectionKey(CONNECTION), 'obj-01J0EXAMPLE')
    ).toMatchObject({ stage: 'cancelled', reason: null })
    expect(await test.engine.statuses(CONNECTION)).toEqual([])
  })

  it('does not hand the worktree to a newer revision while the old worker is unproven', async () => {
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
    test.ports.stopRun = async () => {
      throw new Error('workers still write')
    }

    await test.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame({ revision: 4 }))
    await test.engine.whenIdle()

    const record = await test.store.get(miotsuBuildConnectionKey(CONNECTION), 'obj-01J0EXAMPLE')
    expect(record?.revision).toBe(4)
    expect(record?.stage).toBe('stopping')
    expect(record?.runId).toBe('run-old')
    expect(record?.reason).toContain('workers still write')
    expect(test.dispatchTasks).toHaveLength(0)
  })

  it('stops the running worker when receiving builds is turned off', async () => {
    const test = await harness()
    await test.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
    await test.engine.whenIdle()
    const stopped: string[] = []
    test.ports.stopRun = async (input) => {
      stopped.push(input.runId)
    }

    await test.engine.stopRunningBuilds(CONNECTION, 'Receive builds was turned off.')

    expect(stopped).toHaveLength(1)
    const record = await test.store.get(miotsuBuildConnectionKey(CONNECTION), 'obj-01J0EXAMPLE')
    expect(record?.stage).toBe('blocked')
    expect(record?.reason).toContain('Receive builds was turned off.')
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

  it('aborts an in-flight setup when a newer revision wins the job', async () => {
    let entered: () => void = () => undefined
    let release: () => void = () => undefined
    const ready = new Promise<void>((resolve) => {
      entered = resolve
    })
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let captured: { store: MiotsuBuildStore } | null = null
    const claimRevisions: (number | undefined)[] = []
    const test = await harness({
      beforeCreateWorkspace: async () => {
        entered()
        await gate
      },
      onClaim: async () => {
        const record = await captured?.store.get(
          miotsuBuildConnectionKey(CONNECTION),
          'obj-01J0EXAMPLE'
        )
        claimRevisions.push(record?.revision)
      }
    })
    captured = test
    await test.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame({ revision: 3 }))
    await ready
    test.context.server.objective = {
      ...test.context.server.objective,
      revision: 4,
      version: 4,
      claims: [],
      status: 'available'
    }
    await test.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame({ revision: 4 }))
    release()
    await test.engine.whenIdle()

    expect(claimRevisions).toEqual([4])
    expect((await test.worktrees()).filter((tree) => tree.branch === 'dev/mkt-42')).toHaveLength(1)
    expect(test.dispatchTasks).toHaveLength(1)
    const record = await test.store.get(miotsuBuildConnectionKey(CONNECTION), 'obj-01J0EXAMPLE')
    expect(record).toMatchObject({ revision: 4, stage: 'started' })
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
    const engine = new MiotsuBuildEngine(
      test.store,
      {
        ...test.ports,
        stopRun: async (input) => {
          stopped.push(input.runId)
        }
      },
      test.mailbox
    )
    await engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame({ revision: 4 }))
    await engine.whenIdle()

    expect(stopped).toEqual(['run-old'])
    const record = await test.store.get(miotsuBuildConnectionKey(CONNECTION), 'obj-01J0EXAMPLE')
    expect(record).toMatchObject({ revision: 4, stage: 'blocked' })
    expect(record?.reason).toContain('waiting for revision 4')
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
    const restarted = new MiotsuBuildEngine(test.store, test.ports, test.mailbox)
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
    const fixed = new MiotsuBuildEngine(blocked.store, fixedPorts, blocked.mailbox)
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
    const engine = new MiotsuBuildEngine(test.store, guarded, test.mailbox)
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
