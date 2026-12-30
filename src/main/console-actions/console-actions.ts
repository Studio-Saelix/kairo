// What its owner may do to this computer from Kairo Cloud's console (ADR-0014). Off until they turn it
// on here; every action is checked again and runs through Kairo's own methods.
import { z } from 'zod'
import {
  CONSOLE_ACTION_GROUPS,
  ConsoleActionSchema,
  type ConsoleAction,
  type ConsoleGroup
} from '../../../cloud/packages/connector-contract/src/console-action-messages'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { ConnectorDeliveryResult } from '../../shared/connectors/connector-cloud-contract'
import {
  consoleDeliveryResult,
  refusedBecause,
  type ConsoleOutcome
} from '../lib/console-action-outcome'
import { runOnce } from './console-action-receipts'

const ConsoleDelivery = lazyZodSchema(() =>
  z.object({
    deliveryId: z.string().min(1),
    kind: z.literal('console_action'),
    action: ConsoleActionSchema,
    expiresAt: z.number().int()
  })
)

export type ConsoleActions = {
  /** Its owner turned this group of actions on here. */
  allowed: (group: ConsoleGroup) => boolean
  /** Null for a delivery that isn't a console action. */
  take: (raw: unknown) => ConsoleActionTaken | null
}

export type ConsoleActionTaken = {
  deliveryId: string
  expiresAt: number
  run: () => Promise<ConnectorDeliveryResult>
}

type Run = (action: ConsoleAction, deliveryId: string) => Promise<ConsoleOutcome>

const isRead = (action: ConsoleAction): boolean => action.do.endsWith('.open')

export function consoleActionsOf(deps: {
  allowed: ConsoleActions['allowed']
  run: Run
  receipts: () => Parameters<typeof runOnce>[0]
}): ConsoleActions {
  const act = async (
    action: ConsoleAction,
    deliveryId: string
  ): Promise<ConnectorDeliveryResult> => {
    // Asked again here: the switch may have gone off after the cloud handed this out.
    if (!deps.allowed(CONSOLE_ACTION_GROUPS[action.do])) {
      return consoleDeliveryResult(refusedBecause('switched_off'))
    }
    const run = () => deps.run(action, deliveryId)
    return isRead(action)
      ? consoleDeliveryResult(await run())
      : runOnce(deps.receipts(), deliveryId, action, run)
  }
  return {
    allowed: deps.allowed,
    take: (raw) => {
      const parsed = ConsoleDelivery.safeParse(raw)
      if (!parsed.success) {
        return null
      }
      const { deliveryId, expiresAt, action } = parsed.data
      return { deliveryId, expiresAt, run: () => act(action, deliveryId) }
    }
  }
}
