import { describe, expect, it } from 'vitest'
import {
  issueTestConnection,
  issueTestServer,
  jsonResponse,
  projectFixture
} from './miotsu-issue-test-fixture'
import { listMiotsuProjects } from './miotsu-issue-reader'

const BASE = '/api/integrations/saelix-connect/v1'

describe('Miotsu project list', () => {
  it('follows the provider cursor and dedupes a project repeated by route ref', async () => {
    const base = projectFixture()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture's outer object is untyped by design.
    const project = base.project as Record<string, unknown>
    const withoutId = { ...base, project: { ...project, id: undefined } }
    const server = issueTestServer((request) => {
      if (request.path === `${BASE}/projects?limit=50`) {
        return jsonResponse({ items: [withoutId], nextCursor: 'p2' })
      }
      if (request.path === `${BASE}/projects?limit=50&cursor=p2`) {
        return jsonResponse({ items: [projectFixture()], nextCursor: null })
      }
      return undefined
    })
    const result = await listMiotsuProjects({
      connection: issueTestConnection(),
      token: 'sct_test_token_should_never_leak',
      transport: server.transport
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.items).toHaveLength(1)
      expect(result.value.items[0]?.ref).toBe('acme.MKT')
      expect(result.value.items[0]?.states).toEqual([
        { id: '3', name: 'Todo' },
        { id: '4', name: 'Doing' }
      ])
      expect(result.value.duplicatesSkipped).toBe(1)
      expect(result.value.nextCursor).toBeNull()
    }
  })
})
