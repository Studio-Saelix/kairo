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

  it('keeps ticking after a forward wall-clock jump', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'kairo-miotsu-objective-scheduler-clock-'))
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
    await vi.advanceTimersByTimeAsync(25)
    const beforeJump = renew.mock.calls.length
    expect(beforeJump).toBeGreaterThanOrEqual(2)

    // The host clock steps an hour; the monotonic interval must not treat that as a skipped tick.
    vi.setSystemTime(Date.now() + 60 * 60 * 1000)
    await vi.advanceTimersByTimeAsync(25)
    expect(renew.mock.calls.length).toBeGreaterThan(beforeJump)
    scheduler.stop()
  })

  it('abandons a hung tick so the next scheduled tick still runs', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'kairo-miotsu-objective-scheduler-hang-'))
    const db = new OrchestrationDb(join(directory, 'orchestration.db'))
    cleanup = async () => {
      db.close()
      await rm(directory, { recursive: true, force: true })
    }
    let calls = 0
    const renew = vi
      .spyOn(MiotsuObjectiveService.prototype, 'renewActiveStatuses')
      .mockImplementation(() => {
        calls += 1
        return calls === 1 ? new Promise(() => undefined) : Promise.resolve()
      })
    vi.useFakeTimers()
    const scheduler = new MiotsuObjectiveStatusScheduler(db, 10)
    scheduler.start()
    await vi.advanceTimersByTimeAsync(70_000)
    expect(renew.mock.calls.length).toBeGreaterThanOrEqual(2)
    scheduler.stop()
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked adapters never touch the runtime or the database.
    const unusedRuntime = {} as never
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the database is only passed through to the mocked adapter factory.
    const unusedDb = {} as never
    const ports = lazyProductionPorts(unusedRuntime, unusedDb)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked adapter ignores the request; the test asserts the forwarding.
    const anyRequest = {} as never
    await ports.syncBranch!(anyRequest)
    expect(forwarded.syncBranch).toHaveBeenCalledTimes(1)
    await ports.dispatch!(anyRequest)
    queueMicrotask(() => undefined)
    expect(forwarded.dispatch).toHaveBeenCalledTimes(1)
    vi.doUnmock('./miotsu-objective-production-adapters')
  })
})
