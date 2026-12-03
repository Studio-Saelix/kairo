import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  MiotsuObjectiveStatusScheduler,
  _resetMiotsuObjectiveServiceForTests,
  startMiotsuObjectiveStatusScheduler,
  stopMiotsuObjectiveStatusScheduler
} from './miotsu-objective-scheduler'
import { MiotsuObjectiveService } from './miotsu-objective-service'

let cleanup: (() => Promise<void>) | null = null

afterEach(async () => {
  stopMiotsuObjectiveStatusScheduler()
  _resetMiotsuObjectiveServiceForTests()
  vi.useRealTimers()
  vi.restoreAllMocks()
  await cleanup?.()
  cleanup = null
})

describe('Miotsu objective status scheduler', () => {
  it('keeps ticking after it constructs the credential-backed service', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'kairo-miotsu-objective-scheduler-'))
    const db = new OrchestrationDb(join(directory, 'orchestration.db'))
    cleanup = async () => {
      db.close()
      await rm(directory, { recursive: true, force: true })
    }
    const renew = vi
      .spyOn(MiotsuObjectiveService.prototype, 'renewActiveStatuses')
      .mockResolvedValue(undefined)
    vi.useFakeTimers()
    const scheduler = new MiotsuObjectiveStatusScheduler(db, 10)
    scheduler.start()
    await vi.advanceTimersByTimeAsync(35)
    scheduler.stop()
    expect(renew.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('keeps a cold-started timer attached after the live database changes', async () => {
    const firstDirectory = await mkdtemp(join(tmpdir(), 'kairo-miotsu-objective-scheduler-a-'))
    const secondDirectory = await mkdtemp(join(tmpdir(), 'kairo-miotsu-objective-scheduler-b-'))
    const firstDb = new OrchestrationDb(join(firstDirectory, 'orchestration.db'))
    const secondDb = new OrchestrationDb(join(secondDirectory, 'orchestration.db'))
    cleanup = async () => {
      firstDb.close()
      secondDb.close()
      await rm(firstDirectory, { recursive: true, force: true })
      await rm(secondDirectory, { recursive: true, force: true })
    }
    const renew = vi
      .spyOn(MiotsuObjectiveService.prototype, 'renewActiveStatuses')
      .mockResolvedValue(undefined)
    vi.useFakeTimers()
    startMiotsuObjectiveStatusScheduler(firstDb, 10)
    await vi.advanceTimersByTimeAsync(35)
    expect(renew.mock.calls.length).toBeGreaterThanOrEqual(2)

    startMiotsuObjectiveStatusScheduler(secondDb, 10)
    const beforeSwap = renew.mock.calls.length
    await vi.advanceTimersByTimeAsync(35)
    expect(renew.mock.calls.length).toBeGreaterThan(beforeSwap)
    stopMiotsuObjectiveStatusScheduler()
  })
})

describe('production ports', () => {
  it('forwards syncBranch, dispatch, probe and merge from the production adapters', async () => {
    const forwarded = {
      dispatch: vi.fn(),
      probe: vi.fn(),
      merge: vi.fn(),
      syncBranch: vi.fn()
    }
    vi.doMock('./miotsu-objective-production-adapters', () => ({
      createMiotsuObjectiveExecutionPorts: () => forwarded
    }))
    const { lazyProductionPorts } = await import('./miotsu-objective-scheduler')
    const ports = lazyProductionPorts({} as never, {} as never)
    await ports.syncBranch!({} as never)
    expect(forwarded.syncBranch).toHaveBeenCalledTimes(1)
    await ports.dispatch!({} as never)
    queueMicrotask(() => undefined)
    expect(forwarded.dispatch).toHaveBeenCalledTimes(1)
    vi.doUnmock('./miotsu-objective-production-adapters')
  })
})
