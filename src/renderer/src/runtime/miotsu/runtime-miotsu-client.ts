import type {
  MiotsuConnectArgs,
  MiotsuConnectResult,
  MiotsuDisconnectResult,
  MiotsuSelectionArgs,
  MiotsuStatusResult,
  MiotsuVerifyResult
} from '../../../../shared/miotsu/miotsu-credential-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callRuntimeRpc } from '../rpc/calls/runtime-rpc-call'
import { rowLessSourceTarget } from '../hosts/selection/default-creation-host'
import type { RowLessSource as RuntimeMiotsuSettings } from '../hosts/selection/default-creation-host'

const STATUS_TIMEOUT_MS = 15_000
const MUTATION_TIMEOUT_MS = 30_000

/** Miotsu settings read and act on the selected runtime's keychain, never a renderer copy. */
export async function miotsuStatus(settings: RuntimeMiotsuSettings): Promise<MiotsuStatusResult> {
  return miotsuStatusForTarget(rowLessSourceTarget(settings))
}

export async function miotsuStatusForTarget(
  target: RuntimeClientTarget
): Promise<MiotsuStatusResult> {
  return target.kind === 'environment'
    ? callRuntimeRpc<MiotsuStatusResult>(target, 'miotsu.status', undefined, {
        timeoutMs: STATUS_TIMEOUT_MS
      })
    : window.api.miotsu.status()
}

export async function miotsuConnect(
  settings: RuntimeMiotsuSettings,
  args: MiotsuConnectArgs
): Promise<MiotsuConnectResult> {
  const target = rowLessSourceTarget(settings)
  return target.kind === 'environment'
    ? callRuntimeRpc<MiotsuConnectResult>(target, 'miotsu.connect', args, {
        timeoutMs: MUTATION_TIMEOUT_MS
      })
    : window.api.miotsu.connect(args)
}

export async function miotsuVerify(
  settings: RuntimeMiotsuSettings,
  selection: MiotsuSelectionArgs
): Promise<MiotsuVerifyResult> {
  const target = rowLessSourceTarget(settings)
  return target.kind === 'environment'
    ? callRuntimeRpc<MiotsuVerifyResult>(target, 'miotsu.verify', selection, {
        timeoutMs: MUTATION_TIMEOUT_MS
      })
    : window.api.miotsu.verify(selection)
}

export async function miotsuRevoke(
  settings: RuntimeMiotsuSettings,
  selection: MiotsuSelectionArgs
): Promise<MiotsuDisconnectResult> {
  const target = rowLessSourceTarget(settings)
  return target.kind === 'environment'
    ? callRuntimeRpc<MiotsuDisconnectResult>(target, 'miotsu.disconnect', selection, {
        timeoutMs: MUTATION_TIMEOUT_MS
      })
    : window.api.miotsu.disconnect(selection)
}
