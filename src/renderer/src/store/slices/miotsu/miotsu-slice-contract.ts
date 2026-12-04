import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  MiotsuConnectArgs,
  MiotsuConnectResult,
  MiotsuConnectionStatus,
  MiotsuCredentialError,
  MiotsuCredentialProtection,
  MiotsuDisconnectResult,
  MiotsuSelectionArgs,
  MiotsuVerifyResult
} from '../../../../../shared/miotsu/miotsu-credential-types'
import type { MiotsuPushStatus } from '../../../../../shared/miotsu/miotsu-push-types'

export type MiotsuSlice = {
  miotsuConnections: readonly MiotsuConnectionStatus[]
  miotsuCredentialProtection: MiotsuCredentialProtection | null
  miotsuStatusError: MiotsuCredentialError | null
  miotsuStatusChecked: boolean
  miotsuStatusContextKey: string | null
  miotsuPushStatus: MiotsuPushStatus | null
  miotsuPushContextKey: string | null

  checkMiotsuConnection: (target: RuntimeClientTarget, force?: boolean) => Promise<void>
  checkMiotsuPushStatus: (target: RuntimeClientTarget, force?: boolean) => Promise<void>
  setMiotsuPushStatus: (status: MiotsuPushStatus) => void
  connectMiotsu: (
    target: RuntimeClientTarget,
    args: MiotsuConnectArgs
  ) => Promise<MiotsuConnectResult>
  verifyMiotsuConnection: (
    target: RuntimeClientTarget,
    selection?: MiotsuSelectionArgs
  ) => Promise<MiotsuVerifyResult>
  revokeMiotsuConnection: (
    target: RuntimeClientTarget,
    selection?: MiotsuSelectionArgs
  ) => Promise<MiotsuDisconnectResult>
}

export type MiotsuSliceStateCreator = StateCreator<AppState, [], [], MiotsuSlice>
export type MiotsuSliceSet = Parameters<MiotsuSliceStateCreator>[0]
export type MiotsuSliceGet = Parameters<MiotsuSliceStateCreator>[1]
