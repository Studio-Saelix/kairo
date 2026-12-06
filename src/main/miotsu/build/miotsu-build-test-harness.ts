import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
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
import { MiotsuBuildStore } from './miotsu-build-store'
import { MiotsuJobMailboxStore } from './miotsu-job-mailbox-store'
import { createTestPorts, listWorktrees } from './miotsu-build-test-ports'
import { createRootDispatch } from '../../runtime/orchestration/db/root-dispatch-test-fixture'

const exec = promisify(execFile)

type MutableBuildPorts = {
  -readonly [Key in keyof MiotsuBuildEnginePorts]: MiotsuBuildEnginePorts[Key]
}
export const CONNECTION: MiotsuBuildConnection = {
  installationId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
  apiOrigin: 'https://miotsu.example.test',
  account: 'work'
}
export const DELIVERY_ID = 'kairo-test-delivery'
export const REPO_ID = 'repo-1'

export const SETTINGS: MiotsuBuildSettings = {
  receiveBuilds: true,
  allowedRepoIds: [REPO_ID],
  mappings: [],
  branchPrefix: { branchPrefix: 'git-username', branchPrefixCustom: '' },
  implementationAgent: 'codex',
  reviewerAgent: 'opencode',
  disabledTuiAgents: [],
  agentCmdOverrides: {}
}

export async function createBuildHarness(
  options: {
    objective?: Partial<MiotsuObjectiveRecord>
    settings?: MiotsuBuildSettings
    start?: MiotsuBuildEnginePorts['start']
    preflightIssues?: MiotsuBuildEnginePorts['preflightIssues']
    advance?: MiotsuBuildEnginePorts['advance']
    beforeCreateWorkspace?: () => Promise<void>
    onClaim?: () => Promise<void>
    dispatch?: (task: { issueId: number }) => Promise<
      | { ok: true; dispatchId: string }
      | {
          ok: false
          code: 'launch_failed' | 'not_admitted' | 'unsupported_capability'
          message: string
        }
    >
    storeDirectory?: string
  } = {}
): Promise<{
  root: string
  repoPath: string
  store: MiotsuBuildStore
  mailbox: MiotsuJobMailboxStore
  engine: MiotsuBuildEngine
  context: Awaited<ReturnType<typeof createObjectiveTestContext>>
  dispatchTasks: readonly {
    issueId: number
    branch: string
    repository: string
    baseBranch: string
  }[]
  ports: MutableBuildPorts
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
  const context = await createObjectiveTestContext({
    server,
    executionRefFactory: () => `kairo-execution-ref-${randomUUID()}`,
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
  })
  const settings = options.settings ?? SETTINGS
  const store = new MiotsuBuildStore({ baseDirectory: join(root, 'state') })
  const mailbox = new MiotsuJobMailboxStore({ baseDirectory: join(root, 'state') })
  const localRepo: MiotsuBuildLocalRepo = {
    repoId: REPO_ID,
    repoPath,
    gitUsername: 'dev',
    local: true
  }
  const ports = createTestPorts({
    context,
    options,
    repoPath,
    worktreeRoot,
    localRepo,
    settings
  })
  const engine = new MiotsuBuildEngine(store, ports, mailbox)
  return {
    root,
    repoPath,
    store,
    mailbox,
    engine,
    context,
    dispatchTasks,
    ports,
    settings,
    worktrees: () => listWorktrees(repoPath),
    cleanup: async () => {
      await context.cleanup().catch(() => undefined)
      await rm(root, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}

export function frame(overrides: Partial<MiotsuPushObjectiveFrame> = {}): MiotsuPushObjectiveFrame {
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
