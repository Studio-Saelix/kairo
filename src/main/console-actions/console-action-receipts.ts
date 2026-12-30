// A console action runs once: the cloud hands one out again until it hears how it ended, and this
// computer can stop in between. The receipts live beside every other request's (mutation_receipts).
import { createHash } from 'node:crypto'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { ConnectorDeliveryResult } from '../../shared/connectors/connector-cloud-contract'
import type { ConsoleAction } from '../../../cloud/packages/connector-contract/src/console-action-messages'
import {
  consoleDeliveryResult,
  refusedBecause,
  type ConsoleOutcome
} from '../lib/console-action-outcome'

const CALLER = 'console:actions'
const DONE = 'done'

const receiptOf = (deliveryId: string, action: ConsoleAction) => ({
  callerFingerprint: CALLER,
  requestId: deliveryId,
  method: `console.${action.do}`,
  // Only that it is the same action: what it says is never kept.
  payloadHash: createHash('sha256').update(JSON.stringify(action)).digest('hex')
})

/** Runs `work` unless an earlier process already did, or began to. */
export async function runOnce(
  db: OrchestrationDb,
  deliveryId: string,
  action: ConsoleAction,
  work: () => Promise<ConsoleOutcome>
): Promise<ConnectorDeliveryResult> {
  const receipt = receiptOf(deliveryId, action)
  const { disposition } = db.mutationReceipts.beginMutationReceipt(receipt)
  if (disposition === 'completed') {
    return consoleDeliveryResult({ ok: true })
  }
  if (disposition === 'pending') {
    // Kairo stopped while it ran. It may have happened, so it never runs again.
    return { outcome: 'unknown', reason: 'interrupted' }
  }
  let outcome: ConsoleOutcome
  try {
    outcome = await work()
  } catch (error) {
    console.warn(`[console-actions] ${action.do} failed`, error)
    outcome = refusedBecause('failed')
  }
  if (outcome.ok) {
    db.mutationReceipts.completeMutationReceipt({ ...receipt, receipt: DONE })
  } else {
    // A refusal changed nothing, so asking again is safe.
    db.mutationReceipts.discardPendingMutationReceipt(CALLER, deliveryId)
  }
  return consoleDeliveryResult(outcome)
}
