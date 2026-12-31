import { randomUUID } from 'node:crypto'
import { DESKTOP_RPC_CALLER } from '../runtime/rpc/callers/rpc-caller-identity'
import type { RpcDispatcher } from '../runtime/rpc/dispatcher'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { refusedSaying, type ConsoleOutcome } from '../lib/console-action-outcome'

export type ConsoleRpc = (method: string, params: unknown) => Promise<ConsoleOutcome>

/** Kairo's own methods, run here as its app runs them, so the browser never gets rules of its own. */
export function consoleRpc(runtime: OrcaRuntimeService): ConsoleRpc {
  let dispatcher: RpcDispatcher | null = null
  return async (method, params) => {
    if (!dispatcher) {
      const [{ RpcDispatcher }, { DEFAULT_RPC_DISPATCH_CONFIG }] = await Promise.all([
        import('../runtime/rpc/dispatcher'),
        import('../runtime/rpc/methods/eager-rpc-method-registry')
      ])
      dispatcher = new RpcDispatcher({ runtime, ...DEFAULT_RPC_DISPATCH_CONFIG })
    }
    const response = await dispatcher.dispatch(
      { id: randomUUID(), authToken: 'console-action', method, params },
      { caller: DESKTOP_RPC_CALLER }
    )
    return response.ok ? { ok: true } : refusedSaying('invalid', response.error.message)
  }
}
