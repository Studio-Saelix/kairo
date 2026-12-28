import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  WorkReportSchema,
  type WorkRecord,
  type WorkReport
} from '../../../cloud/packages/connector-contract/src/work-messages'
import { requestConnector } from '../connector-cloud/connector-cloud-request'
import type { ConsoleHost } from './console-work-host'
import { ConsoleWorkSync } from './console-work-sync'

const bot = (id: string, state: 'working' | 'available' = 'available'): WorkRecord => ({
  kind: 'bot',
  id,
  cause: { kind: 'bot', id },
  name: id,
  state
})

const nightly: WorkRecord = {
  kind: 'automation',
  id: 'automation:nightly',
  cause: { kind: 'bot', id: 'one' },
  title: 'Nightly',
  state: 'on',
  changedAt: 1
}

type Rig = {
  account: string | null
  work: WorkRecord[]
  offers: number
  takesWork: boolean
  takes: string[] | undefined
  /** Statuses for the next reports; null loses the answer. 204 once empty. */
  answers: (number | null)[]
  host: ConsoleHost | null
}

function rig() {
  const seen: { account: string | null; report: WorkReport }[] = []
  const state: Rig = {
    account: 'a',
    work: [bot('one')],
    offers: 0,
    takesWork: true,
    takes: undefined,
    answers: [],
    host: null
  }
  const fetchImpl: typeof fetch = async (_url, init) => {
    if (init?.method === 'GET') {
      state.offers++
      return state.takesWork
        ? Response.json({ v: 1, takes: state.takes })
        : new Response(null, { status: 404 })
    }
    const report = WorkReportSchema.parse(JSON.parse(String(init?.body)))
    seen.push({ account: state.account, report })
    const status = state.answers.length > 0 ? state.answers.shift() : 204
    if (!status) {
      throw new TypeError('connection lost')
    }
    return new Response(null, { status })
  }
  const sync = new ConsoleWorkSync({
    cloud: () => ({
      call: (path, body, schema, options) =>
        requestConnector(
          { url: `https://cloud.test${path}`, body, method: options?.method, fetchImpl },
          schema
        ),
      signedInAccount: () => state.account
    }),
    read: async () => state.work,
    automations: () => [nightly],
    host: async () => state.host
  })
  return { state, seen, sync, reports: () => seen.map(({ report }) => report) }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

it('sends everything once, then only what changed, then empty reports', async () => {
  const { state, sync, reports } = rig()
  state.work = [bot('one'), bot('two')]
  await sync.run()
  state.work = [bot('one', 'working')]
  await sync.run()
  await sync.run()
  const [whole, changed, empty] = reports()
  expect(whole).toMatchObject({ seq: 0, records: [{ id: 'one' }, { id: 'two' }], removed: [] })
  expect(changed).toMatchObject({
    epoch: whole!.epoch,
    seq: 1,
    records: [{ id: 'one', state: 'working' }],
    removed: ['two']
  })
  expect(empty).toMatchObject({ epoch: whole!.epoch, seq: 2, records: [], removed: [] })
  sync.stop()
})

it('starts over whole after a lost answer or when the cloud lost its place', async () => {
  const { state, sync, reports } = rig()
  await sync.run()
  state.answers = [null]
  await sync.run()
  await sync.run()
  expect(reports().map(({ seq }) => seq)).toEqual([0, 1, 0])
  state.answers = [409]
  await sync.run()
  expect(reports().map(({ seq }) => seq)).toEqual([0, 1, 0, 1, 0])
  expect(new Set(reports().map(({ epoch }) => epoch)).size).toBe(3)
  sync.stop()
})

it('sends nothing to a cloud without the route, and asks it again after a sign-in', async () => {
  const { state, sync, reports } = rig()
  state.takesWork = false
  await sync.run()
  await sync.run()
  expect(state.offers).toBe(1)
  expect(reports()).toEqual([])
  state.takesWork = true
  sync.retry()
  await vi.advanceTimersByTimeAsync(2_000)
  expect(reports()).toHaveLength(1)
  sync.stop()
})

it('never sends work read for one account as another', async () => {
  const { state, seen, sync } = rig()
  await sync.run()
  const read = state.work
  Object.defineProperty(state, 'work', {
    get: () => {
      state.account = 'b'
      return read
    }
  })
  await sync.run()
  expect(seen.map(({ account }) => account)).toEqual(['a'])
  await sync.run()
  expect(seen.at(-1)).toMatchObject({ account: 'b', report: { seq: 0 } })
  state.account = null
  await sync.run()
  expect(seen).toHaveLength(2)
  sync.stop()
})

it('says each time which computer it is, and whether it only shows another one’s work', async () => {
  const { state, sync, reports } = rig()
  state.host = { name: 'Studio Mac', runsWork: false }
  await sync.run()
  state.host = { name: 'Studio Mac', runsWork: true }
  await sync.run()
  state.host = null
  await sync.run()
  expect(reports().map(({ host }) => host)).toEqual([
    { name: 'Studio Mac', runsWork: false },
    { name: 'Studio Mac', runsWork: true },
    undefined
  ])
})

it('reports automations only to a cloud that takes them', async () => {
  const older = rig()
  await older.sync.run()
  expect(older.reports()[0]?.records.map(({ id }) => id)).toEqual(['one'])
  const newer = rig()
  newer.state.takes = ['automations']
  await newer.sync.run()
  expect(newer.reports()[0]?.records.map(({ id }) => id)).toEqual(['one', 'automation:nightly'])
})
