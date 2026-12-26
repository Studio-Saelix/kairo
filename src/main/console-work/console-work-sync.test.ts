import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  WorkRecord,
  WorkReport
} from '../../../cloud/packages/connector-contract/src/work-messages'
import { ConsoleWorkSync, type ConsoleWorkSyncDeps } from './console-work-sync'

type Cloud = NonNullable<ReturnType<ConsoleWorkSyncDeps['cloud']>>

const bot = (id: string, state: 'working' | 'available' = 'available'): WorkRecord => ({
  kind: 'bot',
  id,
  cause: { kind: 'bot', id },
  name: id,
  state
})

const refused = (status: number | null) => ({ ok: false, status, error: null, retryAfterMs: null })

function rig() {
  const seen: { account: string | null; report: WorkReport }[] = []
  const state = {
    account: 'a' as string | null,
    work: [bot('one')],
    offers: 0,
    offer: { ok: true, value: { v: 1 } } as unknown,
    answers: [] as unknown[]
  }
  const call = async (
    _path: string,
    body: unknown,
    _schema: unknown,
    options: { method: string }
  ) => {
    if (options.method === 'GET') {
      state.offers++
      return state.offer
    }
    seen.push({ account: state.account, report: body as WorkReport })
    return state.answers.shift() ?? { ok: true, value: undefined }
  }
  const sync = new ConsoleWorkSync({
    cloud: () => ({ call: call as Cloud['call'], signedInAccount: () => state.account }),
    read: async () => state.work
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
  state.answers = [refused(null)]
  await sync.run()
  await sync.run()
  expect(reports().map(({ seq }) => seq)).toEqual([0, 1, 0])
  state.answers = [refused(409)]
  await sync.run()
  expect(reports().map(({ seq }) => seq)).toEqual([0, 1, 0, 1, 0])
  expect(new Set(reports().map(({ epoch }) => epoch)).size).toBe(3)
  sync.stop()
})

it('sends nothing to a cloud without the route, and asks it again after a sign-in', async () => {
  const { state, sync, reports } = rig()
  state.offer = refused(404)
  await sync.run()
  await sync.run()
  expect(state.offers).toBe(1)
  expect(reports()).toEqual([])
  state.offer = { ok: true, value: { v: 1 } }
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
