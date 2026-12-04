import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MiotsuPushService } from './miotsu-push-service'
import { configureMiotsuPushService, subscribeMiotsuPushStatus } from './miotsu-push-runtime'

afterEach(() => {
  configureMiotsuPushService(null)
})

describe('Miotsu push status subscription', () => {
  it('keeps a listener when the service is created later', () => {
    configureMiotsuPushService(null)
    const listener = vi.fn()
    const unsubscribe = subscribeMiotsuPushStatus(listener)
    let emit: () => void = () => undefined
    const fake = {
      subscribe: (next: () => void) => {
        emit = next
        return () => undefined
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime only calls subscribe on the configured service.
    configureMiotsuPushService(fake as unknown as MiotsuPushService)

    emit()
    expect(listener).toHaveBeenCalledTimes(1)
    unsubscribe()
    emit()
    expect(listener).toHaveBeenCalledTimes(1)
  })
})
