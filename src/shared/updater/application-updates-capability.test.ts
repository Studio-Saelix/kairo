import { describe, expect, it } from 'vitest'
import {
  APPLICATION_UPDATES_CONFIGURED,
  resolveApplicationUpdatesConfigured
} from './application-updates-capability'

describe('application updates capability', () => {
  it('enables the updater only when the build literal is true', () => {
    expect(resolveApplicationUpdatesConfigured(true)).toBe(true)
    expect(resolveApplicationUpdatesConfigured(false)).toBe(false)
    expect(resolveApplicationUpdatesConfigured(undefined)).toBe(false)
  })

  it('reports a development build as unavailable', () => {
    expect(APPLICATION_UPDATES_CONFIGURED).toBe(false)
  })
})
