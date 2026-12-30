import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ConsoleAction } from '../../../cloud/packages/connector-contract/src/console-action-messages'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { dispatchDelivery, type DispatchMachine } from '../connector-cloud/connector-deliveries'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { refusedBecause, type ConsoleOutcome } from '../lib/console-action-outcome'
import { consoleActionsOf } from './console-actions'

const PAUSE: ConsoleAction = { do: 'bot.pause', botId: 'ada', paused: true }
const OPEN: ConsoleAction = { do: 'bot.open', botId: 'ada' }

let db: OrchestrationDb
let allowed = true
const run = vi.fn<(action: ConsoleAction, deliveryId: string) => Promise<ConsoleOutcome>>()

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
  allowed = true
  run.mockReset().mockResolvedValue({ ok: true })
})
afterEach(() => db.close())

/** One poll's delivery, in a Kairo that starts afresh with what the last one wrote down. */
async function deliver(action: unknown, deliveryId = 'd1', msLeft = 60_000): Promise<unknown> {
  const consoleActions = consoleActionsOf({
    allowed: (group) => allowed && group === 'bots',
    run,
    receipts: () => db
  })
  const machine: DispatchMachine = { consoleActions, runTrigger: async () => false }
  const unused = {}
  const dispatched = dispatchDelivery(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a console action reaches no conversation, so nothing reads the seam.
    unused as ExternalConversationSeam,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a console action reaches no conversation, so nothing reads the host.
    unused as ExternalConversationHost,
    machine,
    { deliveryId, kind: 'console_action', action, expiresAt: 1 },
    () => msLeft
  )
  expect(dispatched?.received).toBe(false)
  return dispatched?.done
}

it('runs an action once, however often the cloud hands it out', async () => {
  expect(await deliver(PAUSE)).toEqual({ outcome: 'accepted', console: {} })
  expect(await deliver(PAUSE)).toEqual({ outcome: 'accepted', console: {} })
  expect(run).toHaveBeenCalledTimes(1)
  await deliver(PAUSE, 'd2')
  expect(run).toHaveBeenCalledTimes(2)
})

it('says it can’t tell, and never runs it again, when Kairo stopped in the middle', async () => {
  run.mockReturnValueOnce(new Promise(() => {}))
  void deliver(PAUSE)
  expect(await deliver(PAUSE)).toEqual({ outcome: 'unknown', reason: 'interrupted' })
  expect(run).toHaveBeenCalledTimes(1)
})

it('may try a refused one again, since it changed nothing', async () => {
  run.mockResolvedValueOnce(refusedBecause('not_running'))
  expect(await deliver(PAUSE)).toEqual({ outcome: 'refused', reason: 'not_running', console: {} })
  expect(await deliver(PAUSE)).toEqual({ outcome: 'accepted', console: {} })
})

it('answers a failure in its own words, never with what went wrong inside', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  run.mockRejectedValueOnce(new Error('/home/someone/secret'))
  expect(await deliver(PAUSE)).toEqual({ outcome: 'refused', reason: 'failed', console: {} })
})

it('refuses everything while the switch is off, reads included', async () => {
  allowed = false
  const refused = { outcome: 'refused', reason: 'switched_off', console: {} }
  expect(await deliver(PAUSE)).toEqual(refused)
  expect(await deliver(OPEN)).toEqual(refused)
  allowed = true
  expect(await deliver({ do: 'branch.open', workId: 'item:1' })).toEqual(refused)
  expect(run).not.toHaveBeenCalled()
})

it('reads afresh each time, and leaves no trace of it', async () => {
  await deliver(OPEN)
  await deliver(OPEN)
  expect(run).toHaveBeenCalledTimes(2)
  expect(db.mutationReceipts.getMutationReceipt('console:actions', 'd1')).toBeUndefined()
})

it('runs nothing it doesn’t know, or whose time is up', async () => {
  expect(await deliver({ do: 'terminal.open' })).toEqual({ outcome: 'unsupported' })
  expect(await deliver(PAUSE, 'd1', 0)).toEqual({ outcome: 'expired' })
  expect(run).not.toHaveBeenCalled()
})
