import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../../runtime/rpc/methods/orchestration/rpc-test-harness'
import { createObjectiveTestContext } from './miotsu-objective-test-fixture'
import { createMiotsuObjectiveExecutionPorts } from './miotsu-objective-production-adapters'
import {
  bindingKey,
  bindings,
  BRANCH,
  OBJECTIVE_ID,
  objective
} from './miotsu-objective-executor-test-data'
import type { MiotsuObjectiveTaskDispatch } from '../../../shared/miotsu/miotsu-objective-types'

vi.mock('../../preflight/installed-agent-detection', () => ({
  detectInstalledAgents: async () => ['codex', 'opencode'],
  agentCommandOverrideDetectionOptions: () => ({})
}))

const execFileAsync = promisify(execFile)
const harness = createOrchestrationRpcHarness()
let cleanup: (() => Promise<void>) | null = null

afterEach(async () => {
  harness.cleanup()
  await cleanup?.()
  cleanup = null
  vi.restoreAllMocks()
})

describe('Miotsu objective worker-start adapter', () => {
  it('launches a Task through the real worker-start placement and records its Dispatch', async () => {
    const { runtime } = harness.setup(false)
    const context = await createObjectiveTestContext({ objective: objective() })
    runtime.parts.crew.setOrchestrationDb(context.db)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture supplies the store fields readiness reads.
    ;(runtime as unknown as { store: unknown }).store = {
      getSettings: () => ({
        disabledTuiAgents: [],
        agentCmdOverrides: {},
        defaultTuiAgent: 'codex',
        objectiveReviewerAgent: 'opencode'
      }),
      getRepos: () => [],
      getAllWorktreeMeta: () => ({})
    }
    const claimed = await context.service.claim({ objective: OBJECTIVE_ID, branch: BRANCH })
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }
    const started = await context.service.start({
      objective: OBJECTIVE_ID,
      runId: claimed.association.runId
    })
    expect(started.ok).toBe(true)
    if (!started.ok) {
      return
    }
    const binding = bindings(context, started.association.runId).find(
      (entry) => entry.issueId === 101
    )!
    const repoDirectory = await mkdtemp(join(tmpdir(), 'kairo-objective-worker-'))
    const git = (...args: string[]) => execFileAsync('git', args, { cwd: repoDirectory })
    await git('init', '-b', 'main')
    await git('config', 'user.email', 'test@example.test')
    await git('config', 'user.name', 'Test')
    await writeFile(join(repoDirectory, 'README.md'), 'objective worker')
    await git('add', 'README.md')
    await git('commit', '-m', 'initial')
    await git('remote', 'add', 'origin', 'https://github.com/acme/miotsu.git')
    await git('checkout', '-b', BRANCH)
    const baseCleanup = context.cleanup
    cleanup = async () => {
      await baseCleanup()
      await rm(repoDirectory, { recursive: true, force: true })
    }
    vi.spyOn(runtime.parts.catalog, 'listWorkspaceReferences').mockResolvedValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the adapter reads only the worktree placement fields.
      {
        worktree: {
          id: 'repo::objective',
          path: repoDirectory,
          branch: BRANCH,
          repo: 'acme/miotsu'
        },
        references: []
      } as never
    )
    vi.spyOn(runtime.parts.host, 'getClientSettings').mockReturnValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the adapter reads only the agent settings.
      {
        defaultTuiAgent: 'codex',
        objectiveReviewerAgent: 'opencode',
        disabledTuiAgents: [],
        agentCmdOverrides: {}
      } as never
    )
    const paneKey = 'tab_objective:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    vi.spyOn(runtime.parts.catalog, 'showManagedTerminalWorkspace').mockResolvedValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: placement reads only workspace identifiers.
      { id: 'repo::objective', repoId: 'repo' } as never
    )
    vi.spyOn(runtime.parts.launches, 'createTerminal').mockResolvedValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: placement reads only the terminal handle and workspace.
      {
        handle: 'term_objective',
        worktreeId: 'repo::objective',
        title: 'objective worker'
      } as never
    )
    vi.spyOn(runtime.parts.records, 'getTerminalPaneKey').mockReturnValue(paneKey)
    vi.spyOn(runtime.parts.records, 'getTerminalProcessIncarnation').mockReturnValue(
      'pty_objective:1'
    )
    vi.spyOn(runtime.parts.orchestration, 'getOrchestrationDispatchAuthority').mockReturnValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only authority fields.
      {
        terminalHandle: 'term_objective',
        paneKey,
        processIncarnation: 'pty_objective:1',
        hostScope: { kind: 'local', hostId: 'local' }
      } as never
    )
    vi.spyOn(runtime.parts.workers, 'resolveOrchestrationAgentLauncher').mockImplementation(
      (selector) => (selector === 'codex' ? 'codex' : undefined)
    )
    vi.spyOn(runtime.parts.workers, 'validateOrchestrationAgentLauncher').mockImplementation(
      () => undefined
    )
    vi.spyOn(runtime.parts.input, 'waitForTerminal').mockResolvedValue({
      handle: 'term_objective',
      condition: 'tui-idle',
      satisfied: true,
      status: 'running',
      exitCode: null
    })
    vi.spyOn(runtime.parts.orchestration, 'getTerminalOrchestrationCliTarget').mockReturnValue({
      cliCommand: 'orca',
      runsOnNativeWindows: false
    })
    vi.spyOn(runtime.parts.input, 'sendTerminalAgentPrompt').mockResolvedValue({
      handle: 'term_objective',
      accepted: true,
      bytesWritten: 1
    })
    vi.spyOn(runtime.parts.agents, 'isTerminalRunningAgent').mockResolvedValue(true)
    vi.spyOn(runtime.parts.workers, 'getExactWorkerProviderSession').mockReturnValue(null)
    vi.spyOn(runtime.parts.queries, 'readTerminal').mockResolvedValue({
      handle: 'term_objective',
      status: 'running',
      tail: [],
      truncated: false,
      nextCursor: '0'
    })
    vi.spyOn(runtime.parts.startupPrompts, 'waitForFreshWorkerComposer').mockResolvedValue({
      handle: 'term_objective',
      condition: 'tui-idle',
      satisfied: true,
      status: 'running',
      exitCode: null
    })
    const dispatch: MiotsuObjectiveTaskDispatch = {
      runId: started.association.runId,
      taskId: binding.taskId,
      issueId: 101,
      issueKind: 'code',
      repository: 'acme/miotsu',
      baseBranch: 'main',
      branch: BRANCH,
      allowedPaths: ['src/**'],
      maxFilesChanged: 200,
      timeoutSeconds: 3600,
      workerClass: 'agent',
      modelClass: 'standard',
      maxConcurrentWorkers: 2
    }
    const ports = createMiotsuObjectiveExecutionPorts(runtime, context.db, {
      readIssueText: async () => ({
        ok: true,
        text: { identifier: 'MKT-101', title: 'Issue 101', description: 'Add the helper.' }
      })
    })
    const launched = await ports.dispatch!(dispatch)
    if (!launched.ok) {
      const dispatchRow = context.db.dispatches.getDispatchContext(binding.taskId)
      expect(dispatchRow).toBeDefined()
    }
    expect(launched.ok).toBe(true)
    if (!launched.ok) {
      return
    }
    expect(context.db.dispatches.getDispatchContextById(launched.dispatchId)?.task_id).toBe(
      binding.taskId
    )
    expect(context.db.tasks.getTask(binding.taskId)?.status).toBe('dispatched')
    expect(
      context.db.getMiotsuObjectiveIssueBinding(bindingKey(started.association), 101)
    ).toBeTruthy()
    await context.db.workerAbandonment.abandonWorkerDispatch(launched.dispatchId, 'test-runtime')

    const wrongRepository = await ports.dispatch!({
      ...dispatch,
      repository: 'other/repo'
    })
    expect(wrongRepository.ok).toBe(false)
    if (!wrongRepository.ok) {
      expect(wrongRepository.message).toContain('bound repository')
    }

    const wrongHost = await ports.dispatch!({
      ...dispatch,
      repository: 'gitlab.com/acme/miotsu'
    })
    expect(wrongHost.ok).toBe(false)
    if (!wrongHost.ok) {
      expect(wrongHost.message).toContain('bound repository')
    }
  })
})
