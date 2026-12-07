import { describe, expect, it } from 'vitest'
import { dispatchIntentIsInFlight } from './miotsu-objective-dispatch-state'

describe('objective dispatch intent', () => {
  it('holds a fresh launch intent so a second advance cannot launch the same Task', () => {
    const now = Date.parse('2026-12-06T09:00:00.000Z')
    expect(
      dispatchIntentIsInFlight(
        { dispatchId: 'pending:task-1', updatedAt: '2026-12-06T08:59:30.000Z' },
        now
      )
    ).toBe(true)
  })

  it('releases a stale intent and never treats a real Dispatch as one', () => {
    const now = Date.parse('2026-12-06T09:00:00.000Z')
    expect(
      dispatchIntentIsInFlight(
        { dispatchId: 'pending:task-1', updatedAt: '2026-12-06T08:50:00.000Z' },
        now
      )
    ).toBe(false)
    expect(
      dispatchIntentIsInFlight({ dispatchId: 'ctx-1', updatedAt: '2026-12-06T08:59:59.000Z' }, now)
    ).toBe(false)
  })
})
