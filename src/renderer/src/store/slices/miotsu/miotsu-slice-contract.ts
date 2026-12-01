import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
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

export type MiotsuSlice = {
  miotsuConnections: readonly MiotsuConnectionStatus[]
  miotsuCredentialProtection: MiotsuCredentialProtection | null
  miotsuStatusError: MiotsuCredentialError | null
  miotsuStatusChecked: boolean
  miotsuStatusContextKey: string | null

  checkMiotsuConnection: (force?: boolean) => Promise<void>
  connectMiotsu: (args: MiotsuConnectArgs) => Promise<MiotsuConnectResult>
  verifyMiotsuConnection: (selection?: MiotsuSelectionArgs) => Promise<MiotsuVerifyResult>
  revokeMiotsuConnection: (selection?: MiotsuSelectionArgs) => Promise<MiotsuDisconnectResult>
}

export type MiotsuSliceStateCreator = StateCreator<AppState, [], [], MiotsuSlice>
export type MiotsuSliceSet = Parameters<MiotsuSliceStateCreator>[0]
export type MiotsuSliceGet = Parameters<MiotsuSliceStateCreator>[1]
