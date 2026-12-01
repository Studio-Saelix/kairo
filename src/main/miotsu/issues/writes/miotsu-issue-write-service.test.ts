import { describe, expect, it } from 'vitest'
import {
  memorySecretStore,
  temporaryCredentialStore,
  testToken
} from '../../credentials/miotsu-credential-test-fixture'
import {
  issueFixture,
  issueTestConnection,
  issueTestServer,
  jsonResponse,
  TEST_INSTALLATION
} from '../miotsu-issue-test-fixture'
import { MiotsuIssueWriteService } from './miotsu-issue-write-service'

const SELECTION = {
  installationId: TEST_INSTALLATION,
  apiOrigin: 'https://miotsu.example.test',
  account: 'work'
}

describe('Miotsu issue write service', () => {
  it('reuses the saved credential and never returns the token', async () => {
    const token = testToken()
    const { store } = await temporaryCredentialStore(memorySecretStore())
    await store.saveConnection(issueTestConnection())
    await store.saveToken(SELECTION, token)
    const server = issueTestServer((request) =>
      request.method === 'POST' && request.path.endsWith('/projects/acme.MKT/issues')
        ? jsonResponse(issueFixture(), 201)
        : undefined
    )
    const service = new MiotsuIssueWriteService({ store, apiTransport: server.transport })

    const result = await service.createIssue({
      project: 'acme.MKT',
      title: 'Ship the integration contract',
      ...SELECTION
    })

    expect(result.ok).toBe(true)
    expect(JSON.stringify(result)).not.toContain(token)
    expect(server.requests[0]?.headers['x-api-key']).toBe(token)
    expect(server.requests[0]?.headers['idempotency-key']?.length).toBeGreaterThanOrEqual(16)
  })

  it('maps a revoked token to reauthentication without leaking it', async () => {
    const token = testToken()
    const { store } = await temporaryCredentialStore(memorySecretStore())
    await store.saveConnection(issueTestConnection())
    await store.saveToken(SELECTION, token)
    const server = issueTestServer(() =>
      jsonResponse({ error: { code: 'unauthenticated', message: 'revoked' } }, 401)
    )
    const service = new MiotsuIssueWriteService({ store, apiTransport: server.transport })

    const result = await service.createComment({
      issue: '42',
      body: 'Starting the assessment.',
      ...SELECTION
    })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.code).toBe('reauth_required')
      expect(JSON.stringify(result.error)).not.toContain(token)
    }
  })
})
