import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { WorkerStopReceipt } from '../../../../../../../shared/orchestration/workers/orchestration-worker-stop-receipt'
import { describeUnconfirmedAgentStop } from '../../../../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'

/**
 * A worker row can settle while the process it spawned still runs, for example after a failed
 * start. Close the terminal it still owns; a live tree that cannot be proven stopped stays unknown.
 */
export async function settleAlreadySettledWorker(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string,
  state: string
): Promise<WorkerStopReceipt> {
  const settled: WorkerStopReceipt = {
    dispatchId,
    state,
    alreadySettled: true,
    processAction: 'none'
  }
  const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)
  if (!resource || resource.ownership_state !== 'owned') {
    return settled
  }
  try {
    const close = await runtime.parts.tabClose.closeTerminal(resource.terminal_handle)
    if (close.ptyKilled) {
      return {
        dispatchId,
        // The row may still read failed, but the process this stop owned is gone.
        state: 'stopped',
        alreadySettled: false,
        processAction: 'closed_agent_terminal',
        close
      }
    }
    return {
      dispatchId,
      state,
      alreadySettled: false,
      processAction: 'closed_agent_terminal',
      close,
      lastError: describeUnconfirmedAgentStop(close)
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // The runtime no longer holding the terminal is absence; anything else leaves it unproven.
    return /not found|no terminal|unknown terminal|does not exist/i.test(message)
      ? settled
      : {
          dispatchId,
          state,
          alreadySettled: false,
          processAction: 'none',
          lastError: message
        }
  }
}
