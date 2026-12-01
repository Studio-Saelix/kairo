import { describe, expect, it, vi } from 'vitest'
import type { MiotsuIssue } from '../../shared/miotsu/miotsu-issue-types'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { formatMiotsuIssueResult } from './miotsu-issue-format'
import { MIOTSU_HANDLERS } from './miotsu'

const ISSUE: MiotsuIssue = {
  id: '42',
  projectId: '7',
  projectRef: 'acme.MKT',
  projectKey: 'MKT',
  identifier: 'MKT-42',
  title: 'Ship the integration contract',
  description: 'Write the portable specification.',
  stateId: '3',
  assigneeUserId: null,
  priority: 'high',
  parentId: null,
  labelIds: ['5'],
  links: [],
  pullRequests: [],
  attachments: [],
  webUrl: 'https://miotsu.example.test/acme/issue/MKT-42',
  version: 4,
  archived: false,
  createdAt: '2026-11-20T10:00:00Z',
  updatedAt: '2026-11-30T12:00:00Z'
}

const CONNECTION = {
  installationId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
  apiOrigin: 'https://miotsu.example.test',
  account: 'work'
}

function readJsonPath(text: string, path: readonly string[]): unknown {
  let value: unknown = JSON.parse(text)
  for (const key of path) {
    if (typeof value !== 'object' || value === null || !(key in value)) {
      return undefined
    }
    value = Object.getOwnPropertyDescriptor(value, key)?.value
  }
  return value
}

function clientReturning(result: unknown, calls: unknown[] = []): RuntimeClient {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls `call`.
  return {
    call: async (method: string, params: unknown) => {
      calls.push({ method, params })
      return {
        id: '1',
        ok: true,
        result,
        _meta: { runtimeId: 'runtime' }
      }
    }
  } as unknown as RuntimeClient
}

describe('Miotsu issue CLI', () => {
  it('prints issue JSON including a hydrated issue but never the token', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const calls: unknown[] = []
    await MIOTSU_HANDLERS['miotsu issue get']!({
      flags: new Map([['issue', 'MKT-42']]),
      client: clientReturning({ ok: true, connection: CONNECTION, issue: ISSUE }, calls),
      cwd: '/',
      json: true
    })
    const output = String(log.mock.calls[0]?.[0] ?? '')
    expect(readJsonPath(output, ['result', 'issue', 'identifier'])).toBe('MKT-42')
    expect(output).not.toMatch(/sct_/)
    expect(calls[0]).toEqual({
      method: 'miotsu.issue.get',
      params: { issue: 'MKT-42' }
    })
    log.mockRestore()
  })

  it('passes list filters and pagination flags to the RPC method', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const calls: unknown[] = []
    await MIOTSU_HANDLERS['miotsu issue list']!({
      flags: new Map<string, string | boolean>([
        ['project', 'acme.MKT'],
        ['state-id', '3'],
        ['include-archived', true],
        ['limit', '25'],
        ['max-pages', '2']
      ]),
      client: clientReturning(
        {
          ok: true,
          connection: CONNECTION,
          page: {
            items: [ISSUE],
            nextCursor: null,
            pagesFetched: 1,
            duplicatesSkipped: 0,
            invalidItemsSkipped: 0,
            truncated: false
          }
        },
        calls
      ),
      cwd: '/',
      json: true
    })
    expect(calls[0]).toEqual({
      method: 'miotsu.issue.list',
      params: {
        project: 'acme.MKT',
        stateId: '3',
        includeArchived: true,
        limit: 25,
        maxPages: 2
      }
    })
    log.mockRestore()
  })

  it('passes search and comment cursor flags to their RPC methods', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const searchCalls: unknown[] = []
    await MIOTSU_HANDLERS['miotsu issue search']!({
      flags: new Map<string, string | boolean>([
        ['project', 'acme.MKT'],
        ['query', 'integration contract'],
        ['state-id', '3'],
        ['limit', '25'],
        ['cursor', 'opaque']
      ]),
      client: clientReturning(
        {
          ok: true,
          connection: CONNECTION,
          page: {
            items: [ISSUE],
            nextCursor: null,
            pagesFetched: 1,
            duplicatesSkipped: 0,
            invalidItemsSkipped: 0,
            truncated: false
          }
        },
        searchCalls
      ),
      cwd: '/',
      json: true
    })
    expect(searchCalls[0]).toEqual({
      method: 'miotsu.issue.search',
      params: {
        project: 'acme.MKT',
        query: 'integration contract',
        stateId: '3',
        limit: 25,
        cursor: 'opaque'
      }
    })

    const commentCalls: unknown[] = []
    await MIOTSU_HANDLERS['miotsu issue comments']!({
      flags: new Map([
        ['issue', 'MKT-42'],
        ['cursor', 'next-page']
      ]),
      client: clientReturning(
        {
          ok: true,
          connection: CONNECTION,
          page: {
            items: [],
            nextCursor: null,
            pagesFetched: 1,
            duplicatesSkipped: 0,
            invalidItemsSkipped: 0,
            truncated: false
          }
        },
        commentCalls
      ),
      cwd: '/',
      json: true
    })
    expect(commentCalls[0]).toEqual({
      method: 'miotsu.issue.comments',
      params: { issue: 'MKT-42', cursor: 'next-page' }
    })
    log.mockRestore()
  })

  it('redacts raw attachment paths in printed text', () => {
    const rawPath = '/attachments/7d444840-9dc0-11d1-b245-5ffdce74fad2/raw'
    const output = formatMiotsuIssueResult({
      ok: true,
      connection: CONNECTION,
      issue: { ...ISSUE, description: `see ${rawPath}` }
    })
    expect(output).not.toContain(rawPath)
    expect(output).toContain('[redacted]')
  })

  it('passes write flags to their RPC methods without printing a token', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const createCalls: unknown[] = []
    await MIOTSU_HANDLERS['miotsu issue create']!({
      flags: new Map<string, string | boolean>([
        ['project', 'acme.MKT'],
        ['title', 'Ship it'],
        ['description', 'Write the contract.'],
        ['state-id', '3'],
        ['label-ids', '5, 8']
      ]),
      client: clientReturning({ ok: true, connection: CONNECTION, issue: ISSUE }, createCalls),
      cwd: '/',
      json: true
    })
    expect(createCalls[0]).toEqual({
      method: 'miotsu.issue.create',
      params: {
        project: 'acme.MKT',
        title: 'Ship it',
        description: 'Write the contract.',
        stateId: '3',
        labelIds: ['5', '8']
      }
    })
    expect(String(log.mock.calls[0]?.[0] ?? '')).not.toMatch(/sct_|x-api-key/)

    const transitionCalls: unknown[] = []
    await MIOTSU_HANDLERS['miotsu issue transition']!({
      flags: new Map<string, string | boolean>([
        ['issue', 'MKT-42'],
        ['to-state-id', '4'],
        ['comment', 'Moved after review.'],
        ['version', '4']
      ]),
      client: clientReturning({ ok: true, connection: CONNECTION, issue: ISSUE }, transitionCalls),
      cwd: '/',
      json: true
    })
    expect(transitionCalls[0]).toEqual({
      method: 'miotsu.issue.transition',
      params: {
        issue: 'MKT-42',
        toStateId: '4',
        comment: 'Moved after review.',
        version: 4
      }
    })

    const linkCalls: unknown[] = []
    await MIOTSU_HANDLERS['miotsu issue link-pr']!({
      flags: new Map([
        ['issue', 'MKT-42'],
        ['url', 'https://code.example.test/acme/app/pull/17']
      ]),
      client: clientReturning(
        {
          ok: true,
          connection: CONNECTION,
          pullRequest: {
            id: '21',
            url: 'https://code.example.test/acme/app/pull/17',
            title: null,
            provider: null,
            state: 'unknown'
          },
          created: true
        },
        linkCalls
      ),
      cwd: '/',
      json: true
    })
    expect(linkCalls[0]).toEqual({
      method: 'miotsu.issue.linkPr',
      params: {
        issue: 'MKT-42',
        url: 'https://code.example.test/acme/app/pull/17'
      }
    })

    const unlinkCalls: unknown[] = []
    await MIOTSU_HANDLERS['miotsu issue unlink-pr']!({
      flags: new Map([
        ['issue', 'MKT-42'],
        ['link-id', '21']
      ]),
      client: clientReturning({ ok: true, connection: CONNECTION }, unlinkCalls),
      cwd: '/',
      json: true
    })
    expect(unlinkCalls[0]).toEqual({
      method: 'miotsu.issue.unlinkPr',
      params: { issue: 'MKT-42', linkId: '21' }
    })
    log.mockRestore()
  })

  it('keeps retryAfterSeconds in the final CLI error and message', async () => {
    let caught: unknown
    try {
      await MIOTSU_HANDLERS['miotsu issue create']!({
        flags: new Map([
          ['project', 'acme.MKT'],
          ['title', 'Ship it']
        ]),
        client: clientReturning({
          ok: false,
          error: {
            code: 'rate_limited',
            message: 'Miotsu rate-limited this request.',
            retryable: true,
            retryAfterSeconds: 3600
          }
        }),
        cwd: '/',
        json: false
      })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(RuntimeClientError)
    if (caught instanceof RuntimeClientError) {
      expect(caught.message).toContain('3600')
      expect(caught.data).toMatchObject({ retryAfterSeconds: 3600, retryable: true })
    }
  })

  it('surfaces a revoked token as an actionable error', async () => {
    await expect(
      MIOTSU_HANDLERS['miotsu issue get']!({
        flags: new Map([['issue', '42']]),
        client: clientReturning({
          ok: false,
          error: {
            code: 'reauth_required',
            message:
              'The Miotsu token is invalid, expired or revoked. Connect again with a new token.'
          }
        }),
        cwd: '/',
        json: false
      })
    ).rejects.toThrow('Connect again')
  })
})
