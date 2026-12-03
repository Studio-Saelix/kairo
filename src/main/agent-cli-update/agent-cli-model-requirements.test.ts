import { beforeEach, expect, it, vi } from 'vitest'

const fetch = vi.hoisted(() => vi.fn())
vi.mock('../network/http-client', () => ({ getMainHttpClient: () => ({ fetch }) }))

import {
  readModelsNeedingCliUpdate,
  resetAgentCliModelRequirementsForTests
} from './agent-cli-model-requirements'

function respond(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

beforeEach(() => {
  fetch.mockReset()
  resetAgentCliModelRequirementsForTests()
})

it('reads the Kairo-hosted model requirements instead of only the bundled list', async () => {
  fetch.mockResolvedValueOnce(
    respond({
      models: [{ agent: 'codex', id: 'future-model', name: 'Future', minVersion: '9.0.0' }]
    })
  )
  await expect(readModelsNeedingCliUpdate('codex', '8.0.0', '10.0.0')).resolves.toEqual([
    { id: 'future-model', name: 'Future', minVersion: '9.0.0' }
  ])
  expect(fetch).toHaveBeenCalledWith(
    'https://raw.githubusercontent.com/Studio-Saelix/kairo/main/src/main/agent-cli-update/agent-cli-model-requirements.json',
    expect.anything()
  )
})

it('falls back to the bundled list when the published list is malformed', async () => {
  fetch.mockResolvedValueOnce(respond({ models: [{ agent: 'codex' }] }))
  const models = await readModelsNeedingCliUpdate('codex', '0.0.0', '99.0.0')
  expect(models.some((model) => model.id === 'gpt-6-luna')).toBe(true)
})
