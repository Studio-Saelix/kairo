import { describe, expect, it } from 'vitest'
import type {
  MiotsuConnectionStatus,
  MiotsuCredentialError
} from '../../../../../shared/miotsu/miotsu-credential-types'
import { resolveMiotsuCardState, resolveMiotsuTokenState } from './miotsu-card-state'

const CONNECTION: MiotsuConnectionStatus = {
  installationId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
  apiOrigin: 'https://miotsu.example.test',
  account: 'work',
  application: { id: 'miotsu', name: 'Miotsu', version: '0.1.0' },
  apiBaseUrl: 'https://miotsu.example.test/api/integrations/saelix-connect/v1',
  webOrigin: 'https://miotsu.example.test',
  webBaseUrl: 'https://miotsu.example.test',
  level: 2,
  scopes: ['project:read'],
  projectIds: [],
  capabilities: [
    { name: 'projects.read', version: 1 },
    { name: 'issues.read', version: 1 },
    { name: 'issues.list', version: 1 },
    { name: 'comments.read', version: 1 }
  ],
  planningProfilePresent: true,
  executionProfilePresent: false,
  executionProfileVersion: null,
  tokenPrefix: 'sct_0123…',
  expiresAt: '2026-09-01T00:00:00.000Z',
  connectedAt: '2026-05-01T12:00:00.000Z',
  lastVerifiedAt: '2026-05-01T12:00:00.000Z',
  credentialPresent: true
}
const NOW = Date.parse('2026-06-01T12:00:00.000Z')
const REAUTH: MiotsuCredentialError = { code: 'reauth_required', message: 'Token rejected' }

describe('miotsu settings card state', () => {
  it('shows a connected connection with its short installation id and token label', () => {
    const state = resolveMiotsuCardState({
      checking: false,
      connections: [CONNECTION],
      protection: { kind: 'os-keychain' }
    })
    expect(state).toMatchObject({ kind: 'connected' })
    if (state.kind === 'connected') {
      expect(state.connections[0]).toMatchObject({
        shortInstallationId: '3f2504e0',
        tokenLabel: 'sct_0123…',
        canVerify: true
      })
    }
  })

  it('surfaces a keychain-unavailable host and disables verify for its saved connection', () => {
    const state = resolveMiotsuCardState({
      checking: false,
      connections: [CONNECTION],
      protection: {
        kind: 'unavailable',
        code: 'keychain_unavailable',
        reason: 'no OS keychain is available'
      }
    })
    expect(state).toMatchObject({
      kind: 'keychain-unavailable',
      reason: 'no OS keychain is available'
    })
    if (state.kind === 'keychain-unavailable') {
      expect(state.connections).toHaveLength(1)
      expect(state.connections[0].canVerify).toBe(false)
    }
  })

  it('reports a rejected token without claiming it was revoked', () => {
    expect(resolveMiotsuTokenState(CONNECTION, REAUTH, NOW)).toBe('rejected')
    expect(
      resolveMiotsuCardState({
        checking: false,
        connections: [CONNECTION],
        protection: { kind: 'os-keychain' }
      })
    ).toMatchObject({ kind: 'connected' })
  })

  it('reports an expired token once its recorded expiry genuinely passes', () => {
    const elapsed = { ...CONNECTION, expiresAt: '2026-05-31T00:00:00.000Z' }
    expect(resolveMiotsuTokenState(elapsed, REAUTH, NOW)).toBe('expired')
    expect(resolveMiotsuTokenState(elapsed, null, NOW)).toBe('expired')
  })

  it('renders connected after a successful verify clears the stale recorded expiry', () => {
    const stale = { ...CONNECTION, expiresAt: '2026-05-31T00:00:00.000Z' }
    expect(resolveMiotsuTokenState(stale, null, NOW)).toBe('expired')
    expect(
      resolveMiotsuTokenState(
        { ...stale, expiresAt: null, lastVerifiedAt: '2026-06-01T12:00:00.000Z' },
        null,
        NOW
      )
    ).toBe('connected')
  })

  it('reports a missing sealed credential separately from a rejected token', () => {
    expect(resolveMiotsuTokenState({ ...CONNECTION, credentialPresent: false }, null, NOW)).toBe(
      'missing'
    )
    const state = resolveMiotsuCardState({
      checking: false,
      connections: [{ ...CONNECTION, credentialPresent: false }],
      protection: { kind: 'os-keychain' }
    })
    expect(state.kind === 'connected' && state.connections[0].canVerify).toBe(false)
  })

  it('reports a status read failure instead of the empty add-token state', () => {
    expect(
      resolveMiotsuCardState({
        checking: false,
        connections: [],
        protection: { kind: 'os-keychain' },
        statusError: { code: 'transport', message: 'Could not read Miotsu status.' }
      })
    ).toEqual({
      kind: 'failed',
      error: { code: 'transport', message: 'Could not read Miotsu status.' }
    })
  })

  it('reports the disconnected card when no connection is saved', () => {
    expect(
      resolveMiotsuCardState({
        checking: false,
        connections: [],
        protection: { kind: 'os-keychain' }
      })
    ).toEqual({ kind: 'disconnected' })
  })
})
