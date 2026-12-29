import type { MiotsuCredentialError } from '../../../../shared/miotsu/miotsu-credential-types'
import type {
  MiotsuObjectiveListFilters,
  MiotsuObjectiveListResult,
  MiotsuObjectiveReadResult
} from '../../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuPushStatusResult } from '../../../../shared/miotsu/miotsu-push-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RpcMethodName } from '../../../../shared/rpc-contract/rpc-params-catalog.generated'
import { callRuntimeRpc } from '../rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '../rpc/calls/runtime-rpc-result'
import type { MiotsuSelection } from './runtime-miotsu-issue-client'

const READ_TIMEOUT_MS = 30_000
const STATUS_TIMEOUT_MS = 15_000

/** Objectives arrive through the same preload surface as the rest of Miotsu, never over HTTP here. */
export async function listMiotsuObjectives(
  target: RuntimeClientTarget,
  selection: MiotsuSelection,
  filters: MiotsuObjectiveListFilters = {}
): Promise<MiotsuObjectiveListResult> {
  const args = { ...selection, ...filters }
  return target.kind === 'environment'
    ? callRpc<MiotsuObjectiveListResult>(target, 'miotsu.objective.list', args, READ_TIMEOUT_MS)
    : window.api.miotsu.objectiveList(args)
}

export async function readMiotsuObjective(
  target: RuntimeClientTarget,
  selection: MiotsuSelection,
  objective: string
): Promise<MiotsuObjectiveReadResult> {
  const args = { ...selection, objective }
  return target.kind === 'environment'
    ? callRpc<MiotsuObjectiveReadResult>(target, 'miotsu.objective.read', args, READ_TIMEOUT_MS)
    : window.api.miotsu.objectiveRead(args)
}

export async function miotsuPushStatus(
  target: RuntimeClientTarget
): Promise<MiotsuPushStatusResult> {
  return target.kind === 'environment'
    ? callRpc<MiotsuPushStatusResult>(target, 'miotsu.push.status', undefined, STATUS_TIMEOUT_MS)
    : window.api.miotsu.pushStatus()
}

async function callRpc<TResult extends { ok: boolean }>(
  target: RuntimeClientTarget,
  method: RpcMethodName,
  params: unknown,
  timeoutMs: number
): Promise<TResult> {
  try {
    return await callRuntimeRpc<TResult>(target, method, params, { timeoutMs })
  } catch (error) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each result union has this failure branch.
    return { ok: false, error: transportError(error) } as unknown as TResult
  }
}

function transportError(error: unknown): MiotsuCredentialError {
  const message =
    error instanceof RuntimeRpcCallError
      ? 'Kairo could not reach the runtime that owns this Miotsu connection.'
      : 'Kairo could not complete the Miotsu request.'
  return { code: 'transport', message, retryable: true }
}
