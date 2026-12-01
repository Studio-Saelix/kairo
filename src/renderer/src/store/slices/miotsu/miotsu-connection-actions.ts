import { getProviderRuntimeContextKey } from '@/runtime/hosts/observations/provider-runtime-context'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import type { MiotsuConnectionStatus } from '../../../../../shared/miotsu/miotsu-credential-types'
import {
  miotsuConnect,
  miotsuRevoke,
  miotsuStatus,
  miotsuVerify
} from '@/runtime/miotsu/runtime-miotsu-client'
import type { MiotsuSlice, MiotsuSliceGet, MiotsuSliceSet } from './miotsu-slice-contract'

type MiotsuConnectionActions = Pick<
  MiotsuSlice,
  'checkMiotsuConnection' | 'connectMiotsu' | 'verifyMiotsuConnection' | 'revokeMiotsuConnection'
>

export function createMiotsuConnectionActions(
  set: MiotsuSliceSet,
  get: MiotsuSliceGet
): MiotsuConnectionActions {
  let statusRead = 0

  const isCurrentContext = (contextKey: string): boolean =>
    getProviderRuntimeContextKey(get().settings) === contextKey

  return {
    checkMiotsuConnection: async (force = false) => {
      const contextKey = getProviderRuntimeContextKey(get().settings)
      if (!force && get().miotsuStatusChecked && get().miotsuStatusContextKey === contextKey) {
        return
      }
      const read = ++statusRead
      if (get().miotsuStatusContextKey !== contextKey) {
        set({ miotsuStatusChecked: false })
      }
      try {
        const result = await miotsuStatus(defaultScopeSource(get().settings))
        if (read !== statusRead || !isCurrentContext(contextKey)) {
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
        if (read !== statusRead || !isCurrentContext(contextKey)) {
          return
        }
        set({ miotsuStatusChecked: true, miotsuStatusContextKey: contextKey })
      }
    },

    connectMiotsu: async (args) => {
      const contextKey = getProviderRuntimeContextKey(get().settings)
      const result = await miotsuConnect(defaultScopeSource(get().settings), args)
      if (result.ok && isCurrentContext(contextKey)) {
        await get().checkMiotsuConnection(true)
      }
      return result
    },

    verifyMiotsuConnection: async (selection = {}) => {
      const contextKey = getProviderRuntimeContextKey(get().settings)
      const result = await miotsuVerify(defaultScopeSource(get().settings), selection)
      if (!isCurrentContext(contextKey)) {
        return result
      }
      if (result.ok) {
        const refreshed = result.verification.status
        set((state) => ({
          miotsuConnections: replaceConnection(state.miotsuConnections, refreshed)
        }))
      } else {
        await get().checkMiotsuConnection(true)
      }
      return result
    },

    revokeMiotsuConnection: async (selection = {}) => {
      const contextKey = getProviderRuntimeContextKey(get().settings)
      const result = await miotsuRevoke(defaultScopeSource(get().settings), selection)
      if (isCurrentContext(contextKey)) {
        await get().checkMiotsuConnection(true)
      }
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
