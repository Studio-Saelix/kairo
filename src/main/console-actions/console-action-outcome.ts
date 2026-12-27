import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type { ConnectorDeliveryResult } from '../../shared/connectors/connector-cloud-contract'
import {
  CONSOLE_ACTION_LIMITS,
  type ConsoleAnswer,
  type ConsoleRefusal
} from '../../../cloud/packages/connector-contract/src/console-action-messages'

/** What an action came to. The cloud passes `answer` to the page that asked and stores none of it. */
export type ConsoleOutcome =
  | { ok: true; answer?: ConsoleAnswer }
  | { ok: false; reason: ConsoleRefusal; answer?: ConsoleAnswer }

export const refusedBecause = (reason: ConsoleRefusal, answer?: ConsoleAnswer): ConsoleOutcome => ({
  ok: false,
  reason,
  ...(answer ? { answer } : {})
})

/** Kairo's own sentence on why it won't, for the person at the page. */
export const refusedSaying = (reason: ConsoleRefusal, message: string): ConsoleOutcome =>
  refusedBecause(reason, { message: sliceAtCodeUnitLimit(message, CONSOLE_ACTION_LIMITS.message) })

/** `console` is always there: it tells the cloud that the reason is one of the contract's. */
export function consoleDeliveryResult(outcome: ConsoleOutcome): ConnectorDeliveryResult {
  const console = outcome.answer ?? {}
  return outcome.ok
    ? { outcome: 'accepted', console }
    : { outcome: 'refused', reason: outcome.reason, console }
}
