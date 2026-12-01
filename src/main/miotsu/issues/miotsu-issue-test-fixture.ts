import { parseDiscoveryManifestJson } from '../../../shared/saelix-connect/discovery-manifest'
import type { MiotsuStoredConnection } from '../../../shared/miotsu/miotsu-credential-types'
import type { MiotsuApiTransport } from '../credentials/miotsu-api-client'
import {
  manifestFromFixture,
  TEST_INSTALLATION,
  TEST_MANIFEST_ORIGIN
} from '../credentials/miotsu-credential-test-fixture'

export { TEST_INSTALLATION }

export const TEST_ISSUE_ID = '42'
export const TEST_ISSUE_IDENTIFIER = 'MKT-42'

export type RecordedIssueRequest = Readonly<{
  path: string
  url: string
  method: string
  headers: Record<string, string>
  body: string | null
}>

export type IssueTestServer = Readonly<{
  transport: MiotsuApiTransport
  requests: RecordedIssueRequest[]
}>

export type IssueTestResponder = (request: RecordedIssueRequest) => Response | undefined

/** Builds a saved Level 4 connection over the checked-in manifest fixture. */
export function issueTestConnection(
  overrides: Partial<MiotsuStoredConnection> = {}
): MiotsuStoredConnection {
  const parsed = parseDiscoveryManifestJson(JSON.stringify(manifestFromFixture()), {
    manifestOrigin: TEST_MANIFEST_ORIGIN
  })
  if (!parsed.ok) {
    throw new Error('the checked-in Miotsu manifest fixture is invalid')
  }
  const manifest = parsed.manifest
  return {
    version: 1,
    installationId: TEST_INSTALLATION,
    apiOrigin: 'https://miotsu.example.test',
    account: 'work',
    apiBaseUrl: 'https://miotsu.example.test/api/integrations/saelix-connect/v1',
    manifestOrigin: 'https://miotsu.example.test',
    webOrigin: 'https://miotsu.example.test',
    loopbackHttp: false,
    confirmedApiOrigin: false,
    authentication: { type: 'api-key', header: 'x-api-key' },
    pinnedAddresses: { 'miotsu.example.test': ['93.184.216.34'] },
    level: 4,
    scopes: ['project:read', 'issue:read', 'comment:read', 'agent-context:read'],
    projectIds: [],
    tokenPrefix: null,
    expiresAt: null,
    connectedAt: '2026-12-01T00:00:00.000Z',
    lastVerifiedAt: null,
    manifest,
    ...overrides
  }
}

/** Records every request and delegates the response to the test. */
export function issueTestServer(responder: IssueTestResponder): IssueTestServer {
  const requests: RecordedIssueRequest[] = []
  return {
    requests,
    transport: {
      async request(url, init): Promise<Response> {
        const parsed = new URL(url)
        const request: RecordedIssueRequest = {
          path: `${parsed.pathname}${parsed.search}`,
          url,
          method: init.method ?? 'GET',
          headers: Object.fromEntries(new Headers(init.headers).entries()),
          body: typeof init.body === 'string' ? init.body : null
        }
        requests.push(request)
        return responder(request) ?? jsonResponse({ error: { code: 'not_found' } }, 404)
      }
    }
  }
}

export function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' }
  })
}

export function issueFixture(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: TEST_ISSUE_ID,
    projectId: '7',
    projectRef: 'acme.MKT',
    projectKey: 'MKT',
    identifier: TEST_ISSUE_IDENTIFIER,
    title: 'Ship the integration contract',
    description: 'Write the portable specification and its fixtures.',
    stateId: '3',
    assigneeUserId: null,
    priority: 'high',
    parentId: null,
    labelIds: ['5', '8'],
    links: [{ id: '11', kind: 'blocks', targetIssueId: '43' }],
    pullRequests: [
      {
        id: '21',
        url: 'https://code.example.test/acme/miotsu/pull/17',
        title: 'docs: add the Saelix Connect specification',
        provider: 'github',
        state: 'open'
      }
    ],
    attachments: [
      {
        id: '7d444840-9dc0-11d1-b245-5ffdce74fad2',
        filename: 'contract.txt',
        contentType: 'text/plain',
        sizeBytes: 2048
      }
    ],
    webUrl: 'https://miotsu.example.test/acme/issue/MKT-42',
    version: 4,
    archived: false,
    createdAt: '2026-11-20T10:00:00Z',
    updatedAt: '2026-11-30T12:00:00Z',
    ...overrides
  }
}

export function commentFixture(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: '91',
    issueId: TEST_ISSUE_ID,
    body: 'Starting the assessment.',
    author: { id: '5', name: 'Ada' },
    replyToId: null,
    createdAt: '2026-11-21T10:00:00Z',
    updatedAt: '2026-11-21T10:00:00Z',
    version: 1,
    deleted: false,
    webUrl: 'https://miotsu.example.test/acme/issue/MKT-42#comment-91',
    ...overrides
  }
}

export function projectFixture(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    project: {
      id: '7',
      key: 'MKT',
      ref: 'acme.MKT',
      name: 'Marketing',
      webUrl: 'https://miotsu.example.test/acme/MKT'
    },
    columns: [
      { id: '3', name: 'Todo' },
      { id: '4', name: 'Doing' }
    ],
    labels: [{ id: '5', name: 'contract' }],
    issueTypes: [{ id: '1', name: 'Task' }],
    ...overrides
  }
}
