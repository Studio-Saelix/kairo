import { describe, expect, it, vi } from 'vitest'
import { awayNote, sendAction, whyNoActions } from './console-actions.js'
import type { ConsoleData, Host } from './console-data.js'

const PAUSE = { do: 'bot.pause', botId: 'ada', paused: true } as const
const send = (answer: Response | Error) => {
  const fetchImpl = vi.fn<typeof fetch>(async () => {
    if (answer instanceof Error) {
      throw answer
    }
    return answer
  })
  const result = sendAction({ machineId: 'm', requestId: 'r', action: PAUSE }, 'csrf', fetchImpl)
  return { result, fetchImpl }
}
const action = (state: string, reason: string | null = null) => ({
  id: 'a',
  do: 'bot.pause',
  state,
  reason
})

describe('sendAction', () => {
  it('sends the page’s token, and hands back what the computer answered', async () => {
    const bot = { name: 'Ada' }
    const { result, fetchImpl } = send(Response.json({ action: action('done'), answer: { bot } }))
    expect(await result).toMatchObject({ ok: true, answer: { bot } })
    expect(fetchImpl.mock.calls[0]?.[1]?.headers).toMatchObject({ 'x-kairo-csrf': 'csrf' })
  })

  it('counts what still waits as sent, and what was refused as a problem', async () => {
    expect(await send(Response.json({ action: action('waiting') })).result).toMatchObject({
      ok: true
    })
    const refused = await send(Response.json({ action: action('refused', 'switched_off') })).result
    expect(refused).toMatchObject({ ok: false, code: 'switched_off' })
    const said = Response.json({
      action: action('refused', 'invalid'),
      answer: { message: 'Pick a name.' }
    })
    expect(await send(said).result).toMatchObject({ ok: false, message: 'Pick a name.' })
  })

  it('never calls it done when the computer missed it or stopped in the middle', async () => {
    expect(await send(Response.json({ action: action('expired') })).result).toMatchObject({
      ok: false
    })
    expect(await send(Response.json({ action: action('unknown') })).result).toMatchObject({
      ok: false
    })
  })

  it('says what to do when it never left', async () => {
    const wrongCode = Response.json({ error: 'step_up_invalid' }, { status: 401 })
    expect(await send(wrongCode).result).toMatchObject({ ok: false, code: 'step_up_invalid' })
    expect(await send(new TypeError('offline')).result).toMatchObject({
      ok: false,
      code: 'network'
    })
    expect(await send(new Response('<html>', { status: 502 })).result).toMatchObject({
      code: 'internal'
    })
  })
})

const dataWith = (
  takesActions: boolean | null,
  online = true,
  groups: string[] | null = null
): ConsoleData =>
  ({
    hosts: {
      body: { hosts: [{ machineId: 'm', hostName: 'Studio', online, revokedAt: null } as Host] }
    },
    work: { body: { hosts: [{ machineId: 'm', takesActions, groups }], records: [] } }
  }) as unknown as ConsoleData

it('says why a computer takes nothing from here, and how to change it', () => {
  expect(whyNoActions(dataWith(true), 'm')).toBeNull()
  expect(whyNoActions(dataWith(false), 'm')).toContain('Allow changes from Kairo Cloud')
  expect(whyNoActions(dataWith(null), 'm')).toContain('newer Kairo')
  expect(whyNoActions(dataWith(true), 'other')).toContain('newer Kairo')
})

it('says the same of pull requests by their own switch', () => {
  const why = (groups: string[] | null) => whyNoActions(dataWith(true, true, groups), 'm', 'pulls')
  expect(why(['bots', 'pulls'])).toBeNull()
  expect(why(['bots'])).toContain('Allow pull requests and issues from Kairo Cloud')
  expect(why(null)).toContain('newer Kairo')
})

it('says how long something waits for a computer that is away', () => {
  expect(awayNote(dataWith(true), 'm', true)).toBeNull()
  expect(awayNote(dataWith(true, false), 'm', true)).toContain('24 hours')
  expect(awayNote(dataWith(true, false), 'm', false)).toContain('5 minutes')
})
