import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'
import type { MiotsuPushStatus } from '../../../shared/miotsu/miotsu-push-types'
import type { MiotsuBuildProject } from '../../../shared/miotsu/miotsu-build-types'

/** The renderer never receives a token; connect accepts one and every reply is metadata only. */
export const miotsuApi = {
  connect: (args: {
    baseUrl: string
    token: string
    account?: string
    expiresAt?: string | null
    allowLoopbackHttp?: boolean
    confirmApiOrigin?: boolean
    confirmAuthentication?: boolean
  }) => ipcRenderer.invoke('miotsu:connect', args),

  status: (args?: { account?: string }) => ipcRenderer.invoke('miotsu:status', args),

  disconnect: (args?: { installationId?: string; apiOrigin?: string; account?: string }) =>
    ipcRenderer.invoke('miotsu:disconnect', args),

  verify: (args?: { installationId?: string; apiOrigin?: string; account?: string }) =>
    ipcRenderer.invoke('miotsu:verify', args),

  objectiveList: (args?: {
    installationId?: string
    apiOrigin?: string
    account?: string
    status?: string
    updatedSince?: string
    includeClosed?: boolean
    limit?: number
    cursor?: string
    maxPages?: number
    maxItems?: number
  }) => ipcRenderer.invoke('miotsu:objective:list', args),

  objectiveRead: (args: {
    objective: string
    installationId?: string
    apiOrigin?: string
    account?: string
  }) => ipcRenderer.invoke('miotsu:objective:read', args),

  pushStatus: () => ipcRenderer.invoke('miotsu:push:status'),

  buildProjects: (): Promise<MiotsuBuildProject[]> => ipcRenderer.invoke('miotsu:build:projects'),

  onPushStatus: (callback: (status: MiotsuPushStatus) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, status: MiotsuPushStatus): void =>
      callback(status)
    ipcRenderer.on('miotsu:pushStatus', listener)
    return () => ipcRenderer.removeListener('miotsu:pushStatus', listener)
  }
} satisfies PreloadApi['miotsu']
