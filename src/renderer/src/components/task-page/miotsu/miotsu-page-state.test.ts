import { describe, expect, it } from 'vitest'
import type {
  MiotsuConnectionStatus,
  MiotsuCredentialError
} from '../../../../../shared/miotsu/miotsu-credential-types'
import { resolveMiotsuPageState } from './miotsu-page-state'

const NOW = Date.parse('2026-12-01T12:00:00.000Z')
const CONNECTION: MiotsuConnectionStatus = {
  installationId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
  apiOrigin: 'https://miotsu.example.test',
  account: 'work',
  application: { id: 'miotsu', name: 'Miotsu', version: '0.1.0' },
  apiBaseUrl: 'https://miotsu.example.test/api/integrations/saelix-connect/v1',
  webOrigin: 'https://miotsu.example.test',
  webBaseUrl: 'https://miotsu.example.test',
  level: 4,
  scopes: ['project:read'],
  projectIds: [],
  capabilities: [{ name: 'issues.list', version: 1 }],
  planningProfilePresent: true,
  executionProfilePresent: false,
  executionProfileVersion: null,
  tokenPrefix: 'sct_0123…',
  expiresAt: '2026-12-02T00:00:00.000Z',
  connectedAt: '2026-12-01T09:00:00.000Z',
  lastVerifiedAt: '2026-12-01T09:00:00.000Z',
  credentialPresent: true
}
const REAUTH: MiotsuCredentialError = { code: 'reauth_required', message: 'Token rejected' }

describe('Miotsu task page state', () => {
  it('waits for the connection check before claiming a state', () => {
    expect(resolveMiotsuPageState({ statusReady: false, connection: null })).toEqual({
      kind: 'checking'
    })
  })

  it('hides the page behind a settings action when nothing is connected', () => {
    expect(resolveMiotsuPageState({ statusReady: true, connection: null })).toEqual({
      kind: 'disconnected'
    })
  })

  it('offers a rejected token an actionable state instead of an empty list', () => {
    expect(
      resolveMiotsuPageState({
        statusReady: true,
        connection: CONNECTION,
        listError: REAUTH,
        now: NOW
      })
    ).toEqual({ kind: 'token-unusable', connection: CONNECTION, token: 'rejected' })
  })

  it('names an expired token when its recorded expiry has passed', () => {
    expect(
      resolveMiotsuPageState({
        statusReady: true,
        connection: { ...CONNECTION, expiresAt: '2026-11-01T00:00:00.000Z' },
        now: NOW
      })
    ).toMatchObject({ kind: 'token-unusable', token: 'expired' })
  })

  it('names a missing sealed token', () => {
    expect(
      resolveMiotsuPageState({
        statusReady: true,
        connection: { ...CONNECTION, credentialPresent: false },
        now: NOW
      })
    ).toMatchObject({ kind: 'token-unusable', token: 'missing' })
  })

  it('keeps a transient list failure in the list rather than replacing the page', () => {
    expect(
      resolveMiotsuPageState({
        statusReady: true,
        connection: CONNECTION,
        listError: { code: 'transport', message: 'offline' },
        now: NOW
      })
    ).toEqual({ kind: 'ready', connection: CONNECTION })
  })
})
