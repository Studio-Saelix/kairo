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
  tokenPrefix: 'sct_0123…',
  expiresAt: '2026-09-01T00:00:00.000Z',
  connectedAt: '2026-05-01T12:00:00.000Z',
  lastVerifiedAt: '2026-05-01T12:00:00.000Z',
  credentialPresent: true
}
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
    expect(resolveMiotsuTokenState(CONNECTION, REAUTH)).toBe('rejected')
    expect(
      resolveMiotsuCardState({
        checking: false,
        connections: [CONNECTION],
        protection: { kind: 'os-keychain' }
      })
    ).toMatchObject({ kind: 'connected' })
  })

  it('reports a rejected token as expired when its recorded expiry passed', () => {
    expect(
      resolveMiotsuTokenState({ ...CONNECTION, expiresAt: '2026-04-01T00:00:00.000Z' }, REAUTH)
    ).toBe('expired')
    expect(
      resolveMiotsuTokenState({ ...CONNECTION, expiresAt: '2026-04-01T00:00:00.000Z' }, null)
    ).toBe('expired')
  })

  it('keeps a successful verify connected even when the recorded expiry is stale', () => {
    expect(
      resolveMiotsuTokenState({ ...CONNECTION, expiresAt: '2026-04-01T00:00:00.000Z' }, null, true)
    ).toBe('connected')
  })

  it('reports a missing sealed credential separately from a rejected token', () => {
    expect(resolveMiotsuTokenState({ ...CONNECTION, credentialPresent: false }, null)).toBe(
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
