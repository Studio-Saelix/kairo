import { describe, expect, it } from 'vitest'
import {
  memorySecretStore,
  temporaryCredentialStore,
  testToken
} from '../credentials/miotsu-credential-test-fixture'
import { MiotsuIssueService } from './miotsu-issue-service'
import {
  issueTestConnection,
  issueTestServer,
  jsonResponse,
  TEST_INSTALLATION
} from './miotsu-issue-test-fixture'

const SELECTION = {
  installationId: TEST_INSTALLATION,
  apiOrigin: 'https://miotsu.example.test',
  account: 'work'
}

describe('Miotsu issue service', () => {
  it('maps a revoked token 401 to an actionable reauthentication error without the token', async () => {
    const token = testToken()
    const { store } = await temporaryCredentialStore(memorySecretStore())
    await store.saveConnection(issueTestConnection())
    await store.saveToken(SELECTION, token)
    const server = issueTestServer(() =>
      jsonResponse({ error: { code: 'unauthenticated', message: 'revoked' } }, 401)
    )
    const service = new MiotsuIssueService({ store, apiTransport: server.transport })

    const result = await service.getIssue({ issue: '42', ...SELECTION })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.code).toBe('reauth_required')
      expect(result.error.message).toContain('Connect again')
      expect(JSON.stringify(result.error)).not.toContain(token)
    }
    expect(server.requests[0]?.headers['x-api-key']).toBe(token)
  })

  it('exposes only read operations on the issue service', () => {
    const methods = Object.getOwnPropertyNames(MiotsuIssueService.prototype)
    expect(methods.filter((name) => /write|create|transition|execute/i.test(name))).toEqual([])
    expect(methods).toEqual(
      expect.arrayContaining(['getIssue', 'listIssues', 'listComments', 'getContext'])
    )
  })

  it('reports a missing credential without trying the network', async () => {
    const { store } = await temporaryCredentialStore(memorySecretStore())
    await store.saveConnection(issueTestConnection())
    const server = issueTestServer(() => undefined)
    const service = new MiotsuIssueService({ store, apiTransport: server.transport })

    const result = await service.getIssue({ issue: '42', ...SELECTION })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.code).toBe('credential_missing')
    }
    expect(server.requests).toHaveLength(0)
  })
})
