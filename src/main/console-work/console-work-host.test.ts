import { expect, it, vi } from 'vitest'
import { consoleHostReader } from './console-work-host'

const { listEnvironments } = vi.hoisted(() => ({ listEnvironments: vi.fn() }))
vi.mock('../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  listEnvironments
}))

function read(kept: {
  bots?: number
  projectsOn?: (string | null)[]
  servers?: number
  allows?: boolean
}) {
  listEnvironments.mockResolvedValue(Array.from({ length: kept.servers ?? 0 }))
  const store = {
    getBots: () => Array.from({ length: kept.bots ?? 0 }),
    getSettings: () => ({ consoleBotActionsEnabled: kept.allows }),
    getRepos: () => (kept.projectsOn ?? []).map((executionHostId) => ({ executionHostId }))
  }
  return consoleHostReader({ readMachineName: () => ' Studio Mac ' }, store, '/data')()
}

it('runs work unless all it has is another computer to show', async () => {
  const shows = { name: 'Studio Mac', runsWork: false, takesActions: false }
  const runs = { name: 'Studio Mac', runsWork: true, takesActions: false }
  expect(await read({ servers: 1 })).toEqual(shows)
  expect(await read({ servers: 1, projectsOn: ['runtime:server-1'] })).toEqual(shows)
  expect(await read({ servers: 1, projectsOn: ['runtime:server-1', null] })).toEqual(runs)
  expect(await read({ servers: 1, projectsOn: ['ssh:box'] })).toEqual(runs)
  expect(await read({ servers: 1, bots: 1 })).toEqual(runs)
  expect(await read({})).toEqual(runs)
})

it('counts as running work when its servers can’t be read', async () => {
  const pending = read({})
  listEnvironments.mockRejectedValue(new Error('locked'))
  expect(await pending).toEqual({ name: 'Studio Mac', runsWork: true, takesActions: false })
})

it('says that its owner lets the console act here, once they do', async () => {
  expect(await read({ allows: true })).toMatchObject({ takesActions: true })
})
