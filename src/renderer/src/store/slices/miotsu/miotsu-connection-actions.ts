import type { MiotsuConnectionStatus } from '../../../../../shared/miotsu/miotsu-credential-types'
import { translate } from '@/i18n/i18n'
import {
  miotsuConnect,
  miotsuRevoke,
  miotsuStatus,
  miotsuTargetKey,
  miotsuVerify
} from '@/runtime/miotsu/runtime-miotsu-client'
import { miotsuPushStatus } from '@/runtime/miotsu/runtime-miotsu-push-client'
import type { MiotsuSlice, MiotsuSliceGet, MiotsuSliceSet } from './miotsu-slice-contract'

type MiotsuConnectionActions = Pick<
  MiotsuSlice,
  | 'checkMiotsuConnection'
  | 'checkMiotsuPushStatus'
  | 'connectMiotsu'
  | 'setMiotsuPushStatus'
  | 'verifyMiotsuConnection'
  | 'revokeMiotsuConnection'
>

export function createMiotsuConnectionActions(
  set: MiotsuSliceSet,
  get: MiotsuSliceGet
): MiotsuConnectionActions {
  let statusRead = 0
  let pushRead = 0

  return {
    setMiotsuPushStatus: (status) => {
      set({ miotsuPushStatus: status })
    },

    checkMiotsuPushStatus: async (target, force = false) => {
      const contextKey = miotsuTargetKey(target)
      if (!force && get().miotsuPushStatus !== null && get().miotsuPushContextKey === contextKey) {
        return
      }
      const read = ++pushRead
      const result = await miotsuPushStatus(target)
      if (read !== pushRead) {
        return
      }
      if (result.ok) {
        set({ miotsuPushStatus: result.status, miotsuPushContextKey: contextKey })
      } else {
        set({ miotsuPushContextKey: contextKey })
      }
    },
    checkMiotsuConnection: async (target, force = false) => {
      const contextKey = miotsuTargetKey(target)
      if (!force && get().miotsuStatusChecked && get().miotsuStatusContextKey === contextKey) {
        return
      }
      const read = ++statusRead
      if (get().miotsuStatusContextKey !== contextKey) {
        set({ miotsuStatusChecked: false })
      }
      try {
        const result = await miotsuStatus(target)
        if (read !== statusRead) {
          return
        }
        set(
          result.ok
            ? {
                miotsuConnections: result.connections,
                miotsuCredentialProtection: result.credentialProtection,
                miotsuStatusError: null,
                miotsuStatusChecked: true,
                miotsuStatusContextKey: contextKey
              }
            : {
                miotsuStatusError: result.error,
                miotsuStatusChecked: true,
                miotsuStatusContextKey: contextKey
              }
        )
      } catch {
        if (read !== statusRead) {
          return
        }
        set({
          miotsuStatusError: {
            code: 'transport',
            message: translate(
              'settings.integrations.miotsu.statusTransportError',
              'Kairo could not read Miotsu connections from this runtime.'
            )
          },
          miotsuStatusChecked: true,
          miotsuStatusContextKey: contextKey
        })
      }
    },

    connectMiotsu: async (target, args) => {
      const result = await miotsuConnect(target, args)
      if (result.ok) {
        await get().checkMiotsuConnection(target, true)
      }
      return result
    },

    verifyMiotsuConnection: async (target, selection = {}) => {
      const result = await miotsuVerify(target, selection)
      if (result.ok) {
        const refreshed = result.verification.status
        set((state) => ({
          miotsuConnections: replaceConnection(state.miotsuConnections, refreshed)
        }))
      } else {
        await get().checkMiotsuConnection(target, true)
      }
      return result
    },

    revokeMiotsuConnection: async (target, selection = {}) => {
      const result = await miotsuRevoke(target, selection)
      await get().checkMiotsuConnection(target, true)
      return result
    }
  }
}

function replaceConnection(
  connections: readonly MiotsuConnectionStatus[],
  refreshed: MiotsuConnectionStatus
): readonly MiotsuConnectionStatus[] {
  return connections.map((connection) =>
    connection.installationId === refreshed.installationId &&
    connection.apiOrigin === refreshed.apiOrigin &&
    connection.account === refreshed.account
      ? refreshed
      : connection
  )
}
