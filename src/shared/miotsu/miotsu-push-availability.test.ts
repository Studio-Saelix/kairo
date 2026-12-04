import { describe, expect, it } from 'vitest'
import type { MiotsuConnectionStatus } from './miotsu-credential-types'
import {
  resolveMiotsuPushAvailability,
  resolveMiotsuPushDisplayName
} from './miotsu-push-availability'

const CAPABILITIES = [
  { name: 'objectives.delegate', version: 1 },
  { name: 'objectives.claim', version: 1 },
  { name: 'objectives.push', version: 1 }
]

const SCOPES = ['objectives:read', 'objectives:claim', 'objectives:status']

function status(overrides: Partial<MiotsuConnectionStatus> = {}): MiotsuConnectionStatus {
  return {
    installationId: 'installation-1',
    apiOrigin: 'https://miotsu.example.test',
    account: 'work',
    application: { id: 'miotsu', name: 'Miotsu' },
    apiBaseUrl: 'https://miotsu.example.test/api',
    webOrigin: 'https://miotsu.example.test',
    webBaseUrl: 'https://miotsu.example.test',
    level: 3,
    scopes: SCOPES,
    projectIds: [],
    capabilities: CAPABILITIES,
    planningProfilePresent: true,
    executionProfilePresent: true,
    executionProfileVersion: '1',
    tokenPrefix: null,
    expiresAt: null,
    connectedAt: '2026-12-04T08:00:00Z',
    lastVerifiedAt: '2026-12-04T08:05:00Z',
    credentialPresent: true,
    ...overrides
  }
}

describe('Miotsu push availability', () => {
  it('requires the push capability and the read and claim scopes', () => {
    expect(resolveMiotsuPushAvailability(status())).toMatchObject({ available: true })

    expect(
      resolveMiotsuPushAvailability(
        status({ capabilities: CAPABILITIES.filter((entry) => entry.name !== 'objectives.push') })
      )
    ).toMatchObject({
      available: false,
      reason: 'capability-missing',
      missingCapability: 'objectives.push'
    })

    expect(resolveMiotsuPushAvailability(status({ scopes: ['objectives:read'] }))).toMatchObject({
      available: false,
      reason: 'scope-missing',
      missingScopes: ['objectives:claim']
    })
  })

  it('uses operator text for the delivery name and never an address-shaped value', () => {
    expect(resolveMiotsuPushDisplayName('Studio')).toBe('Studio')
    expect(resolveMiotsuPushDisplayName('  Studio  ')).toBe('Studio')
    expect(resolveMiotsuPushDisplayName('')).toBe('Kairo desktop')
    expect(resolveMiotsuPushDisplayName(null)).toBe('Kairo desktop')
    expect(resolveMiotsuPushDisplayName('studio.example.test')).toBe('Kairo desktop')
    expect(resolveMiotsuPushDisplayName('198.51.100.20')).toBe('Kairo desktop')
    expect(resolveMiotsuPushDisplayName('dev@example.test')).toBe('Kairo desktop')
    expect(resolveMiotsuPushDisplayName('https://example.test')).toBe('Kairo desktop')
    expect(resolveMiotsuPushDisplayName('/srv/studio')).toBe('Kairo desktop')
  })
})
