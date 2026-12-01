import type {
  MiotsuConnectArgs,
  MiotsuConnectResult,
  MiotsuDisconnectResult,
  MiotsuSelectionArgs,
  MiotsuStatusResult,
  MiotsuVerifyResult
} from '../../../../shared/miotsu/miotsu-credential-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { runtimeTargetEnvironmentId } from '../rpc/targets/runtime-client-target'
import { callRuntimeRpc } from '../rpc/calls/runtime-rpc-call'

const STATUS_TIMEOUT_MS = 15_000
const MUTATION_TIMEOUT_MS = 30_000

/** Stable scope key for status reads, matching how the settings host is addressed. */
export function miotsuTargetKey(target: RuntimeClientTarget): string {
  return runtimeTargetEnvironmentId(target) ?? 'local'
}

/** Miotsu settings read and act on the selected runtime's keychain, never a renderer copy. */
export async function miotsuStatus(target: RuntimeClientTarget): Promise<MiotsuStatusResult> {
  return target.kind === 'environment'
    ? callRuntimeRpc<MiotsuStatusResult>(target, 'miotsu.status', undefined, {
        timeoutMs: STATUS_TIMEOUT_MS
      })
    : window.api.miotsu.status()
}

export async function miotsuConnect(
  target: RuntimeClientTarget,
  args: MiotsuConnectArgs
): Promise<MiotsuConnectResult> {
  return target.kind === 'environment'
    ? callRuntimeRpc<MiotsuConnectResult>(target, 'miotsu.connect', args, {
        timeoutMs: MUTATION_TIMEOUT_MS
      })
    : window.api.miotsu.connect(args)
}

export async function miotsuVerify(
  target: RuntimeClientTarget,
  selection: MiotsuSelectionArgs
): Promise<MiotsuVerifyResult> {
  return target.kind === 'environment'
    ? callRuntimeRpc<MiotsuVerifyResult>(target, 'miotsu.verify', selection, {
        timeoutMs: MUTATION_TIMEOUT_MS
      })
    : window.api.miotsu.verify(selection)
}

export async function miotsuRevoke(
  target: RuntimeClientTarget,
  selection: MiotsuSelectionArgs
): Promise<MiotsuDisconnectResult> {
  return target.kind === 'environment'
    ? callRuntimeRpc<MiotsuDisconnectResult>(target, 'miotsu.disconnect', selection, {
        timeoutMs: MUTATION_TIMEOUT_MS
      })
    : window.api.miotsu.disconnect(selection)
}
