import { expect, it, vi } from 'vitest'
import type { MiotsuConnectionStatus } from '../../shared/miotsu/miotsu-credential-types'
import { consoleToolsReader, type ConsoleToolSource } from './console-work-tools'

const miotsu = (overrides: Partial<MiotsuConnectionStatus> = {}): MiotsuConnectionStatus => ({
  installationId: 'i',
  apiOrigin: 'https://miotsu.test',
  account: 'a',
  application: { id: 'miotsu', name: 'Miotsu' },
  apiBaseUrl: 'https://miotsu.test/api',
  webOrigin: 'https://miotsu.test',
  webBaseUrl: 'https://miotsu.test',
  level: 1,
  scopes: ['issue:read', 'issue:create', 'comment:create'],
  projectIds: [],
  capabilities: [
    { name: 'issues.create', version: 1 },
    { name: 'issues.transition', version: 1 },
    { name: 'comments.create', version: 1 }
  ],
  planningProfilePresent: true,
  executionProfilePresent: false,
  executionProfileVersion: null,
  tokenPrefix: null,
  expiresAt: null,
  connectedAt: '',
  lastVerifiedAt: '2026-12-29T00:00:00Z',
  credentialPresent: true,
  ...overrides
})

const source = (overrides: Partial<ConsoleToolSource> = {}): ConsoleToolSource => ({
  linear: async () => true,
  jira: async () => false,
  miotsu: async () => [miotsu()],
  programs: async () => ({ github: true, gitlab: false }),
  ...overrides
})

it('lists each tool it is signed in to, with what that sign-in allows', async () => {
  const read = consoleToolsReader(source())
  await read()
  expect(await read()).toEqual([
    { id: 'github', name: 'GitHub', allows: ['create', 'move', 'comment', 'link_pull_request'] },
    { id: 'linear', name: 'Linear', allows: ['create', 'move', 'comment', 'link_pull_request'] },
    { id: 'miotsu', name: 'Miotsu', allows: ['create', 'comment'] }
  ])
})

it('keeps the others when one is dropped or can’t be read', async () => {
  const names = async (overrides: Partial<ConsoleToolSource>) => {
    const read = consoleToolsReader(source(overrides))
    await read()
    return (await read()).map(({ id }) => id)
  }
  expect(await names({ miotsu: async () => [miotsu({ credentialPresent: false })] })).toEqual([
    'github',
    'linear'
  ])
  expect(await names({ linear: () => Promise.reject(new Error('locked')) })).toEqual([
    'github',
    'miotsu'
  ])
})

it('asks GitHub’s and GitLab’s programs only now and then', async () => {
  let now = 0
  const programs = vi.fn(async () => ({ github: true, gitlab: true }))
  const read = consoleToolsReader(source({ programs }), () => now)
  await read()
  now = 29 * 60_000
  await read()
  expect(programs).toHaveBeenCalledTimes(1)
  now = 30 * 60_000
  await read()
  expect(programs).toHaveBeenCalledTimes(2)
})
