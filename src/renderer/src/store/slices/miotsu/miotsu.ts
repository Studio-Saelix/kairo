import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import { createMiotsuConnectionActions } from './miotsu-connection-actions'
import type { MiotsuSlice } from './miotsu-slice-contract'

export const createMiotsuSlice: StateCreator<AppState, [], [], MiotsuSlice> = (set, get) => ({
  miotsuConnections: [],
  miotsuCredentialProtection: null,
  miotsuStatusError: null,
  miotsuStatusChecked: false,
  miotsuStatusContextKey: null,
  miotsuPushStatus: null,
  miotsuPushContextKey: null,
  ...createMiotsuConnectionActions(set, get)
})
