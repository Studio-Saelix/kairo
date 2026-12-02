import { describe, expect, it } from 'vitest'
import type { MiotsuConnectionStatus } from '../../../../../shared/miotsu/miotsu-credential-types'
import { findMiotsuTaskConnections } from './miotsu-provider-availability'

const CONNECTION: MiotsuConnectionStatus = {
  installationId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
  apiOrigin: 'https://miotsu.example.test',
  account: 'work',
  application: { id: 'miotsu', name: 'Miotsu' },
  apiBaseUrl: 'https://miotsu.example.test/api/integrations/saelix-connect/v1',
  webOrigin: 'https://miotsu.example.test',
  webBaseUrl: 'https://miotsu.example.test',
  level: 4,
  scopes: ['project:read'],
  projectIds: [],
  capabilities: [],
  planningProfilePresent: true,
  executionProfilePresent: false,
  executionProfileVersion: null,
  tokenPrefix: null,
  expiresAt: null,
  connectedAt: '2026-12-01T00:00:00.000Z',
  lastVerifiedAt: '2026-12-01T00:00:00.000Z',
  credentialPresent: true
}

describe('Miotsu provider switcher availability', () => {
  it('shows the provider for a verified connection that advertises planning', () => {
    expect(findMiotsuTaskConnections([CONNECTION])).toEqual([CONNECTION])
  })

  it('hides the provider when the manifest has no planning profile', () => {
    expect(findMiotsuTaskConnections([{ ...CONNECTION, planningProfilePresent: false }])).toEqual(
      []
    )
  })

  it('hides the provider when no connection was ever verified', () => {
    expect(findMiotsuTaskConnections([{ ...CONNECTION, lastVerifiedAt: null }])).toEqual([])
  })

  it('keeps a revoked token visible so the page can explain it', () => {
    expect(
      findMiotsuTaskConnections([{ ...CONNECTION, credentialPresent: false }])[0]?.credentialPresent
    ).toBe(false)
  })

  it('disappears cleanly with no connections', () => {
    expect(findMiotsuTaskConnections([])).toEqual([])
  })

  it('returns both verified planning connections so the page can offer a selector', () => {
    const second = { ...CONNECTION, account: 'personal' }
    expect(findMiotsuTaskConnections([CONNECTION, second])).toEqual([CONNECTION, second])
  })
})
