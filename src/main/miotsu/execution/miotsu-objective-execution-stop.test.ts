import { spawn, type ChildProcess } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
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

function readPidFile(path: string): number | null {
  try {
    const pid = Number(readFileSync(path, 'utf8'))
    return pid > 0 ? pid : null
  } catch {
    return null
  }
}

/**
 * A real agent-shaped tree: the parent and its child both trap SIGTERM and write a marker, so the
 * test can prove the first signal was delivered and ignored before only SIGKILL can stop them.
 */
async function spawnStubbornTree(): Promise<{
  parent: ChildProcess
  childPid: number
  termMarker: string
}> {
  directory = await mkdtemp(join(tmpdir(), 'kairo-stop-tree-'))
  const childPidFile = join(directory, 'child.pid')
  const termMarker = join(directory, 'term.log')
  const script = `
    trap 'printf parent >> ${JSON.stringify(termMarker)}' TERM
    ( trap 'printf child >> ${JSON.stringify(termMarker)}' TERM; printf '%s' $$ > ${JSON.stringify(childPidFile)}; while :; do sleep 1; done ) &
    while :; do sleep 1; done
  `
  const parent = spawn('/bin/sh', ['-c', script], { detached: true, stdio: 'ignore' })
  tree = parent
  let childPid = 0
  await vi.waitFor(
    () => {
      childPid = readPidFile(childPidFile) ?? 0
      expect(childPid).toBeGreaterThan(0)
    },
    { timeout: 5_000 }
  )
  return { parent, childPid, termMarker }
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

    const { parent, childPid, termMarker } = await spawnStubbornTree()
    let attempts = 0
    const stopWorker = async (dispatchId: string): Promise<WorkerStopReceipt> => {
      attempts += 1
      if (attempts === 1) {
        // The first signal is ignored, exactly as a real agent with a signal handler would.
        process.kill(-parent.pid!, 'SIGTERM')
        await vi.waitFor(() => expect(readFileSync(termMarker, 'utf8')).toContain('parent'), {
          timeout: 5_000
        })
        return {
          dispatchId,
          state: 'stopping',
          alreadySettled: false,
          processAction: 'none'
        }
      }
      process.kill(-parent.pid!, 'SIGKILL')
      await vi.waitFor(() => expect(processAlive(parent.pid!)).toBe(false), { timeout: 5_000 })
      await vi.waitFor(() => expect(processAlive(childPid)).toBe(false), { timeout: 5_000 })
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
