import { describe, expect, it } from 'vitest'
import {
  issueFixture,
  issueTestConnection,
  issueTestServer,
  jsonResponse
} from './miotsu-issue-test-fixture'
import {
  listMiotsuIssues,
  parseMiotsuIssueReference,
  readMiotsuIssue,
  searchMiotsuIssues
} from './miotsu-issue-reader'

const BASE = '/api/integrations/saelix-connect/v1'

describe('Miotsu issue reference', () => {
  it('separates the durable id from the human identifier', () => {
    expect(parseMiotsuIssueReference('42')).toEqual({ kind: 'id', id: '42' })
    expect(parseMiotsuIssueReference('MKT-42')).toEqual({
      kind: 'identifier',
      projectKey: 'MKT',
      sequenceNumber: '42',
      identifier: 'MKT-42'
    })
    expect(parseMiotsuIssueReference('..')).toBeNull()
  })
})

describe('Miotsu issue reader', () => {
  const access = (server: ReturnType<typeof issueTestServer>) => ({
    connection: issueTestConnection(),
    token: 'sct_test_token_should_never_leak',
    transport: server.transport
  })

  it('reads an issue by durable id', async () => {
    const server = issueTestServer((request) =>
      request.path === `${BASE}/issues/42` ? jsonResponse(issueFixture()) : undefined
    )
    const result = await readMiotsuIssue(access(server), '42')
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.identifier).toBe('MKT-42')
      expect(result.value.projectRef).toBe('acme.MKT')
      expect(result.value.projectKey).toBe('MKT')
      expect(result.value.webUrl).toBe('https://miotsu.example.test/acme/issue/MKT-42')
      expect(result.value.pullRequests[0]?.url).toBe(
        'https://code.example.test/acme/miotsu/pull/17'
      )
    }
    expect(server.requests).toHaveLength(1)
    expect(server.requests[0]?.method).toBe('GET')
  })

  it('reads an issue by human identifier', async () => {
    const server = issueTestServer((request) =>
      request.path === `${BASE}/projects/MKT/issues/42` ? jsonResponse(issueFixture()) : undefined
    )
    const result = await readMiotsuIssue(access(server), 'MKT-42')
    expect(result.ok).toBe(true)
    expect(server.requests[0]?.path).toBe(`${BASE}/projects/MKT/issues/42`)
  })

  it('rejects a non-HTTPS, userinfo or foreign-origin read-model URL', async () => {
    const server = issueTestServer((request) =>
      request.path === `${BASE}/issues/42`
        ? jsonResponse(
            issueFixture({
              webUrl: 'javascript:alert(1)',
              pullRequests: [
                { id: '1', url: 'http://code.example.test/pr/1', state: 'open' },
                { id: '2', url: 'https://user:pass@code.example.test/pr/2', state: 'open' },
                { id: '3', url: 'https://code.example.test/pr/3', state: 'open' }
              ]
            })
          )
        : undefined
    )
    const result = await readMiotsuIssue(access(server), '42')
    expect(result.ok).toBe(true)
    if (result.ok) {
      // The bad server URL is ignored; the manifest template supplies a safe URL.
      expect(result.value.webUrl).toBe('https://miotsu.example.test/acme/issue/MKT-42')
      expect(result.value.pullRequests.map((entry) => entry.url)).toEqual([
        null,
        null,
        'https://code.example.test/pr/3'
      ])
    }
  })

  it('ignores a server webUrl on another origin and derives from the manifest template', async () => {
    const server = issueTestServer((request) =>
      request.path === `${BASE}/issues/42`
        ? jsonResponse(issueFixture({ webUrl: 'https://elsewhere.example.test/acme/issue/MKT-42' }))
        : undefined
    )
    const result = await readMiotsuIssue(access(server), '42')
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.webUrl).toBe('https://miotsu.example.test/acme/issue/MKT-42')
    }
  })

  it('deduplicates page items by id across pages and stops on a repeated cursor', async () => {
    const server = issueTestServer((request) => {
      if (request.path === `${BASE}/projects/MKT/issues?limit=50`) {
        return jsonResponse({
          items: [issueFixture({ id: '1' }), issueFixture({ id: '2' })],
          nextCursor: 'cursor-1'
        })
      }
      if (request.path === `${BASE}/projects/MKT/issues?limit=50&cursor=cursor-1`) {
        return jsonResponse({
          items: [issueFixture({ id: '2' }), issueFixture({ id: '3' })],
          nextCursor: null
        })
      }
      return undefined
    })
    const result = await listMiotsuIssues(access(server), { project: 'MKT' })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.items.map((issue) => issue.id)).toEqual(['1', '2', '3'])
      expect(result.value.duplicatesSkipped).toBe(1)
      expect(result.value.pagesFetched).toBe(2)
      expect(result.value.nextCursor).toBeNull()
    }
  })

  it('stops when a page repeats its cursor', async () => {
    const server = issueTestServer((request) => {
      if (request.path === `${BASE}/projects/MKT/issues?limit=50`) {
        return jsonResponse({ items: [issueFixture()], nextCursor: 'same' })
      }
      if (request.path === `${BASE}/projects/MKT/issues?limit=50&cursor=same`) {
        return jsonResponse({ items: [issueFixture()], nextCursor: 'same' })
      }
      return undefined
    })
    const result = await listMiotsuIssues(access(server), { project: 'MKT' })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.detail).toBe('repeated_cursor')
    }
    expect(server.requests).toHaveLength(2)
  })

  it('searches with q and the documented search filters', async () => {
    const server = issueTestServer((request) =>
      request.path.startsWith(`${BASE}/projects/MKT/issues/search?`)
        ? jsonResponse({ items: [issueFixture()], nextCursor: null })
        : undefined
    )
    const result = await searchMiotsuIssues(access(server), {
      project: 'MKT',
      query: 'integration contract',
      stateId: '3',
      includeArchived: true,
      limit: 25
    })
    expect(result.ok).toBe(true)
    expect(server.requests[0]?.path).toContain(`${BASE}/projects/MKT/issues/search?`)
    const url = new URL(server.requests[0]!.url)
    expect(url.searchParams.get('q')).toBe('integration contract')
    expect(url.searchParams.get('stateId')).toBe('3')
    expect(url.searchParams.get('includeArchived')).toBe('true')
    expect(url.searchParams.get('limit')).toBe('25')
  })

  it('rejects an empty search query', async () => {
    const server = issueTestServer(() => jsonResponse({ items: [], nextCursor: null }))
    const result = await searchMiotsuIssues(access(server), { project: 'MKT', query: '   ' })
    expect(result.ok).toBe(false)
    expect(server.requests).toHaveLength(0)
  })

  it('sends the documented filters and rejects a date-only filter', async () => {
    const server = issueTestServer((request) =>
      request.path.startsWith(`${BASE}/projects/MKT/issues?`)
        ? jsonResponse({ items: [], nextCursor: null })
        : undefined
    )
    const result = await listMiotsuIssues(access(server), {
      project: 'MKT',
      filters: {
        stateId: '3',
        labelId: '5',
        priority: 'high',
        createdSince: '2026-11-01T00:00:00Z',
        includeArchived: true
      },
      limit: 25
    })
    expect(result.ok).toBe(true)
    const url = new URL(server.requests[0]!.url)
    expect(url.searchParams.get('stateId')).toBe('3')
    expect(url.searchParams.get('labelId')).toBe('5')
    expect(url.searchParams.get('priority')).toBe('high')
    expect(url.searchParams.get('createdSince')).toBe('2026-11-01T00:00:00Z')
    expect(url.searchParams.get('includeArchived')).toBe('true')
    expect(url.searchParams.get('limit')).toBe('25')

    const rejected = await listMiotsuIssues(access(server), {
      project: 'MKT',
      filters: { createdSince: '2026-11-01' }
    })
    expect(rejected.ok).toBe(false)
  })
})
