import { spawn, type ChildProcess } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { WorkerStopReceipt } from '../../../shared/orchestration/workers/orchestration-worker-stop-receipt'
import { createObjectiveTestContext } from './miotsu-objective-test-fixture'
import { stopRunExecution } from './miotsu-objective-execution-stop'
import { OBJECTIVE_ID, objective } from './miotsu-objective-executor-test-data'

let cleanup: (() => Promise<void>) | null = null
let tree: ChildProcess | null = null
let directory: string | null = null

afterEach(async () => {
  if (tree?.pid !== undefined) {
    try {
      process.kill(-tree.pid, 'SIGKILL')
    } catch {}
  }
  tree = null
  if (directory !== null) {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined)
  }
  directory = null
  await cleanup?.()
  cleanup = null
})

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
  } catch {
    return false
  }
  return true
}

async function waitForExit(pid: number, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (processAlive(pid)) {
    if (Date.now() >= deadline) {
      throw new Error(`process ${pid} is still alive`)
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

/**
 * A real agent-shaped tree: the parent and its child both ignore SIGTERM, so only an escalated
 * stop can prove the tree gone.
 */
async function spawnStubbornTree(): Promise<{ parent: ChildProcess; childPid: number }> {
  directory = await mkdtemp(join(tmpdir(), 'kairo-stop-tree-'))
  const childPidFile = join(directory, 'child.pid')
  const script = `
    trap '' TERM
    ( trap '' TERM; printf '%s' $$ > ${JSON.stringify(childPidFile)}; while :; do sleep 1; done ) &
    while :; do sleep 1; done
  `
  const parent = spawn('/bin/sh', ['-c', script], { detached: true, stdio: 'ignore' })
  tree = parent
  const deadline = Date.now() + 5_000
  for (;;) {
    try {
      const childPid = Number(readFileSync(childPidFile, 'utf8'))
      if (childPid > 0) {
        return { parent, childPid }
      }
    } catch {}
    if (Date.now() >= deadline) {
      throw new Error('the stub agent tree did not start')
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

describe.skipIf(process.platform === 'win32')('objective Run stop proof', () => {
  it('refuses to settle a stop while the real process tree is alive', async () => {
    const context = await createObjectiveTestContext({
      objective: objective({}, [101])
    })
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: OBJECTIVE_ID,
      branch: 'feat/stop-proof'
    })
    if (!claimed.ok) {
      throw new Error(claimed.error.message)
    }
    const started = await context.service.start({
      objective: OBJECTIVE_ID,
      runId: claimed.association.runId
    })
    if (!started.ok) {
      throw new Error(started.error.message)
    }
    const key = {
      installationId: started.association.installationId,
      apiOrigin: started.association.apiOrigin,
      account: started.association.account,
      objectiveId: started.association.objectiveId,
      revision: started.association.revision
    }
    context.db.setMiotsuObjectiveIssueDispatch(key, 101, 'dispatch-with-real-tree')

    const { parent, childPid } = await spawnStubbornTree()
    let attempts = 0
    const stopWorker = async (dispatchId: string): Promise<WorkerStopReceipt> => {
      attempts += 1
      if (attempts === 1) {
        // The first signal is ignored, exactly as a real agent with a signal handler would.
        try {
          process.kill(-parent.pid!, 'SIGTERM')
        } catch {}
        await new Promise((resolve) => setTimeout(resolve, 100))
        return {
          dispatchId,
          state: 'stopping',
          alreadySettled: false,
          processAction: 'none'
        }
      }
      process.kill(-parent.pid!, 'SIGKILL')
      await waitForExit(parent.pid!)
      await waitForExit(childPid)
      return {
        dispatchId,
        state: 'stopped',
        alreadySettled: false,
        processAction: 'closed_agent_terminal'
      }
    }

    await expect(
      stopRunExecution(
        context.db,
        context.service.executor,
        stopWorker,
        started.association,
        started.association.runId,
        'Miotsu cancelled this objective.'
      )
    ).rejects.toThrow('Could not stop every Dispatch')
    expect(attempts).toBe(1)
    expect(processAlive(parent.pid!)).toBe(true)
    expect(processAlive(childPid)).toBe(true)

    await expect(
      stopRunExecution(
        context.db,
        context.service.executor,
        stopWorker,
        started.association,
        started.association.runId,
        'Miotsu cancelled this objective.'
      )
    ).resolves.toBeDefined()
    expect(attempts).toBe(2)
    expect(processAlive(parent.pid!)).toBe(false)
    expect(processAlive(childPid)).toBe(false)
  })
})
