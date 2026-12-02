import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  MiotsuObjectiveStatusScheduler,
  _resetMiotsuObjectiveServiceForTests,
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
})
