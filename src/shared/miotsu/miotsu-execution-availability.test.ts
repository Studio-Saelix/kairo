import { describe, expect, it } from 'vitest'
import { resolveMiotsuExecutionAvailability } from '../../shared/miotsu/miotsu-execution-availability'
import type { MiotsuConnectionStatus } from '../../shared/miotsu/miotsu-credential-types'

const BASE: MiotsuConnectionStatus = {
  installationId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
  apiOrigin: 'https://miotsu.example.test',
  account: 'work',
  application: { id: 'miotsu', name: 'Miotsu', version: '0.1.0' },
  apiBaseUrl: 'https://miotsu.example.test/api/integrations/saelix-connect/v1',
  webOrigin: 'https://miotsu.example.test',
  webBaseUrl: 'https://miotsu.example.test',
  level: 4,
  scopes: [
    'objectives:read',
    'objectives:claim',
    'objectives:status',
    'objectives:cancel',
    'evidence:write'
  ],
  projectIds: [],
  capabilities: [
    { name: 'objectives.delegate', version: 1 },
    { name: 'objectives.claim', version: 1 },
    { name: 'evidence.report', version: 1 }
  ],
  planningProfilePresent: true,
  executionProfilePresent: true,
  executionProfileVersion: '1',
  tokenPrefix: 'sct_test',
  expiresAt: null,
  connectedAt: '2026-12-02T00:00:00Z',
  lastVerifiedAt: '2026-12-02T00:00:00Z',
  credentialPresent: true
}

describe('Miotsu execution capability gating', () => {
  it('enables Level 4 operations only from advertised capabilities and granted scopes', () => {
    const availability = resolveMiotsuExecutionAvailability(BASE)
    expect(availability.available).toBe(true)
    if (!availability.available) {
      return
    }
    expect(availability.level).toBe(4)
    expect(availability.read).toBe(true)
    expect(availability.claim).toBe(true)
    expect(availability.status).toBe(true)
    expect(availability.complete).toBe(true)
    expect(availability.evidence).toBe(true)
  })

  it('disables delegation when the execution profile is absent', () => {
    const availability = resolveMiotsuExecutionAvailability({
      ...BASE,
      executionProfilePresent: false,
      executionProfileVersion: null,
      capabilities: []
    })
    expect(availability.available).toBe(false)
    if (availability.available) {
      return
    }
    expect(availability.reason).toBe('profile-missing')
  })

  it('disables delegation on a missing capability rather than inferring it from the profile', () => {
    const availability = resolveMiotsuExecutionAvailability({
      ...BASE,
      capabilities: [{ name: 'objectives.delegate', version: 1 }]
    })
    expect(availability.available).toBe(false)
    if (availability.available) {
      return
    }
    expect(availability.reason).toBe('capability-missing')
    expect(availability.missingCapability).toBe('objectives.claim')
  })

  it('keeps completion off when evidence.report is not advertised', () => {
    const availability = resolveMiotsuExecutionAvailability({
      ...BASE,
      capabilities: [
        { name: 'objectives.delegate', version: 1 },
        { name: 'objectives.claim', version: 1 }
      ]
    })
    expect(availability.available).toBe(true)
    if (!availability.available) {
      return
    }
    expect(availability.level).toBe(3)
    expect(availability.complete).toBe(false)
    expect(availability.evidence).toBe(false)
  })

  it('locks operations whose scopes the token did not report', () => {
    const availability = resolveMiotsuExecutionAvailability({
      ...BASE,
      scopes: ['objectives:read']
    })
    expect(availability.available).toBe(true)
    if (!availability.available) {
      return
    }
    expect(availability.read).toBe(true)
    expect(availability.claim).toBe(false)
    expect(availability.status).toBe(false)
    expect(availability.complete).toBe(false)
    expect(availability.missingScopes).toContain('objectives:claim')
  })
})
