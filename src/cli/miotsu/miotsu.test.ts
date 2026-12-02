import { describe, expect, it, vi } from 'vitest'
import type { RuntimeClient } from '../runtime/client'
import type { MiotsuConnectionStatus } from '../../shared/miotsu/miotsu-credential-types'
import { MIOTSU_HANDLERS } from './miotsu'
import { formatMiotsuStatus, formatMiotsuStatusList } from './miotsu-format'

const STATUS: MiotsuConnectionStatus = {
  installationId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
  apiOrigin: 'https://miotsu.example.test',
  account: 'work',
  application: { id: 'miotsu', name: 'Miotsu', version: '0.1.0' },
  apiBaseUrl: 'https://miotsu.example.test/api/integrations/saelix-connect/v1',
  webOrigin: 'https://miotsu.example.test',
  webBaseUrl: 'https://miotsu.example.test',
  level: 4,
  scopes: ['project:read', 'issue:read'],
  projectIds: [],
  capabilities: [
    { name: 'projects.read', version: 1 },
    { name: 'issues.read', version: 1 },
    { name: 'issues.list', version: 1 }
  ],
  planningProfilePresent: true,
  executionProfilePresent: false,
  executionProfileVersion: null,
  tokenPrefix: 'sct_0123…',
  expiresAt: '2026-09-01T00:00:00.000Z',
  connectedAt: '2026-06-01T12:00:00.000Z',
  lastVerifiedAt: '2026-06-01T12:00:00.000Z',
  credentialPresent: true
}

describe('Miotsu CLI status output', () => {
  it('prints the installation, origin, account, level, scopes and expiry', () => {
    const output = formatMiotsuStatus(STATUS)
    expect(output).toContain('Miotsu 0.1.0 — https://miotsu.example.test')
    expect(output).toContain('account: work')
    expect(output).toContain('installation: 3f2504e0-4f89-41d3-9a0c-0305e82c3301')
    expect(output).toContain('level: 4')
    expect(output).toContain('scopes: project:read, issue:read')
    expect(output).toContain('expires: 2026-09-01T00:00:00.000Z')
    expect(output).toContain('token: sct_0123… stored in the OS keychain')
  })

  it('prints a clear empty and keychain-unavailable result', () => {
    expect(formatMiotsuStatusList([], { kind: 'os-keychain' })).toBe('No saved Miotsu connections.')
    expect(
      formatMiotsuStatusList([], {
        kind: 'unavailable',
        reason: 'no OS keychain is available',
        code: 'keychain_unavailable'
      })
    ).toBe('No saved Miotsu connections. no OS keychain is available')
  })

  it('runs the status command and never prints token material', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls `call`, which this fake implements with the success envelope.
    const client = {
      call: async () => ({
        id: '1',
        ok: true,
        result: {
          ok: true,
          connections: [STATUS],
          credentialProtection: { kind: 'os-keychain' }
        },
        _meta: { runtimeId: 'runtime' }
      })
    } as unknown as RuntimeClient

    await MIOTSU_HANDLERS['miotsu status']({
      flags: new Map(),
      client,
      cwd: '/',
      json: false
    })

    const output = String(log.mock.calls[0]?.[0] ?? '')
    expect(output).toContain('account: work')
    expect(output).not.toMatch(/sct_[0-9a-f]{16,}/)
    log.mockRestore()
  })

  it('surfaces a partial revocation failure with manual recovery', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls `call`, which this fake implements with the failure envelope.
    const client = {
      call: async () => ({
        id: '2',
        ok: true,
        result: {
          ok: false,
          error: {
            code: 'revocation_failed',
            message:
              'Miotsu did not confirm revocation. Kairo deleted the local sealed copy, but the token may still be valid on the server; revoke it manually.'
          }
        },
        _meta: { runtimeId: 'runtime' }
      })
    } as unknown as RuntimeClient

    await expect(
      MIOTSU_HANDLERS['miotsu disconnect']({
        flags: new Map(),
        client,
        cwd: '/',
        json: false
      })
    ).rejects.toThrow('may still be valid on the server')
  })
})
