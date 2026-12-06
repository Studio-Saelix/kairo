/* eslint-disable curly, unicorn/throw-new-error, unicorn/prefer-ternary, unicorn/no-array-reverse, typescript/array-type, typescript/consistent-type-assertions, max-lines -- SAFETY: QG probes are kept verbatim; casts only widen readonly test doubles to the adapter signatures. */
import { describe, expect, it, vi, afterEach } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  CONNECTION,
  DELIVERY_ID,
  SETTINGS,
  createBuildHarness,
  frame
} from '../build/miotsu-build-test-harness'
import { createObjectiveTestContext } from './miotsu-objective-test-fixture'
import {
  BRANCH,
  OBJECTIVE_ID,
  objective,
  ports,
  bindings
} from './miotsu-objective-executor-test-data'
import { MiotsuObjectiveExecutor } from './miotsu-objective-executor'
import { createMiotsuObjectiveExecutionPorts } from './miotsu-objective-production-adapters'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

describe('QG PR #87 security and lifecycle invariant probes', () => {
  it('refuses before workspace creation when origin uses a different HTTP port', async () => {
    let workspaceCalls = 0
    const test = await createBuildHarness({
      beforeCreateWorkspace: async () => {
        workspaceCalls++
      }
    })
    cleanups.push(test.cleanup)
    await promisify(execFile)(
      'git',
      ['remote', 'set-url', 'origin', 'https://example.test:8443/acme/miotsu.git'],
      { cwd: test.repoPath }
    )
    await test.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
    await test.engine.whenIdle()
    expect(workspaceCalls).toBe(0)
    expect(test.context.server.objective.claims).toHaveLength(0)
  })

  it('refuses claim and launch when receiveBuilds is turned off during preflight', async () => {
    let entered!: () => void
    let release!: () => void
    const waiting = new Promise<void>((r) => {
      entered = r
    })
    const gate = new Promise<void>((r) => {
      release = r
    })
    const settings = { ...SETTINGS, allowedRepoIds: [...SETTINGS.allowedRepoIds] }
    const test = await createBuildHarness({
      settings,
      preflightIssues: async () => {
        entered()
        await gate
        return { ok: true }
      }
    })
    cleanups.push(test.cleanup)
    await test.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
    await waiting
    settings.receiveBuilds = false
    release()
    await test.engine.whenIdle()
    expect(test.dispatchTasks).toHaveLength(0)
    expect(test.context.server.objective.claims).toHaveLength(0)
  })

  it('clears the launch heartbeat timer on a branch sync refusal', async () => {
    const context = await createObjectiveTestContext({ objective: objective() })
    cleanups.push(context.cleanup)
    const claimed = await context.service.claim({ objective: OBJECTIVE_ID, branch: BRANCH })
    if (!claimed.ok) throw Error(claimed.error.message)
    const started = await context.service.start({
      objective: OBJECTIVE_ID,
      runId: claimed.association.runId
    })
    if (!started.ok) throw Error(started.error.message)
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const executor = new MiotsuObjectiveExecutor(
      context.db,
      ports(
        {
          syncBranch: (async () => ({
            ok: false,
            message: 'synthetic local fetch unavailable'
          })) as never
        },
        context.db
      )
    )
    await executor.advance(started.association, context.server.objective)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('clears the renewal timer and releases the pending slot if launch rejects', async () => {
    const context = await createObjectiveTestContext({ objective: objective() })
    cleanups.push(context.cleanup)
    const claimed = await context.service.claim({ objective: OBJECTIVE_ID, branch: BRANCH })
    if (!claimed.ok) throw Error(claimed.error.message)
    const started = await context.service.start({
      objective: OBJECTIVE_ID,
      runId: claimed.association.runId
    })
    if (!started.ok) throw Error(started.error.message)
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const executor = new MiotsuObjectiveExecutor(
      context.db,
      ports(
        {
          dispatch: async () => {
            throw Error('synthetic issue-reader rejection')
          }
        },
        context.db
      )
    )
    await executor.advance(started.association, context.server.objective)
    const ids = bindings(context, started.association.runId).map((b) => b.dispatchId)
    expect(ids.some((id) => id?.startsWith('pending:'))).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('turns a rejected issue reader into a structured local refusal inside dispatch', async () => {
    const runtime = {
      listWorkspaceReferences: async () => ({
        worktree: { id: 'synthetic::workspace', path: '/tmp/synthetic', branch: 'work' }
      }),
      getClientSettings: () => ({ defaultTuiAgent: 'codex' })
    }
    const adapter = createMiotsuObjectiveExecutionPorts(runtime as never, {} as never, {
      readIssueText: async () => {
        throw Error('synthetic issue-reader rejection')
      }
    })
    const result = await adapter.dispatch!({
      role: 'implementation',
      issueKind: 'non_code',
      workerClass: 'agent',
      modelClass: 'standard'
    } as never)
    expect(result.ok).toBe(false)
  })
})
