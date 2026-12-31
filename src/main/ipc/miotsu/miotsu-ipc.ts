import { BrowserWindow, ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { getMiotsuConnectionService } from '../../miotsu/credentials/miotsu-service'
import {
  getMiotsuPushService,
  notifyMiotsuPushConnectionChanged,
  subscribeMiotsuPushStatus
} from '../../miotsu/push/miotsu-push-runtime'
import type { MiotsuPushService } from '../../miotsu/push/miotsu-push-service'
import type {
  MiotsuConnectArgs,
  MiotsuCredentialError,
  MiotsuSelectionArgs,
  MiotsuStatusArgs
} from '../../../shared/miotsu/miotsu-credential-types'
import type {
  MiotsuObjectiveListFilters,
  MiotsuObjectiveListResult,
  MiotsuObjectiveReadResult,
  MiotsuObjectiveStatus
} from '../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuPushStatusResult } from '../../../shared/miotsu/miotsu-push-types'
import type { MiotsuBuildProject } from '../../../shared/miotsu/miotsu-build-types'
import type { MiotsuConnectionService } from '../../miotsu/credentials/miotsu-connection-service'

export { MIOTSU_IPC_CHANNELS } from './miotsu-ipc-channels'

export type MiotsuIpcDeps = Readonly<{
  listObjectives: (
    args: MiotsuSelectionArgs & MiotsuObjectiveListFilters
  ) => Promise<MiotsuObjectiveListResult>
  readObjective: (
    args: MiotsuSelectionArgs & { objective: string }
  ) => Promise<MiotsuObjectiveReadResult>
  pushStatus: () => Promise<MiotsuPushStatusResult>
  buildProjects: () => Promise<readonly MiotsuBuildProject[]>
}>

/**
 * Renderer-facing Miotsu surface. A token may arrive once on connect; every response is status
 * and metadata only, never the token. REQ-039 and REQ-053.
 */
export function registerMiotsuHandlers(
  ipc: IpcHandleRegistrar = ipcMain,
  service: MiotsuConnectionService = getMiotsuConnectionService(),
  deps: MiotsuIpcDeps = lazyMiotsuIpcDeps()
): void {
  ipc.handle('miotsu:connect', async (_event, args: unknown) => {
    const input = connectArgs(args)
    if (!input.ok) {
      return input
    }
    const result = await service.connect(input.args)
    if (result.ok) {
      notifyMiotsuPushConnectionChanged(selectionOf(result.status))
    }
    return result
  })

  ipc.handle('miotsu:status', async (_event, args?: unknown) => {
    return service.status(statusArgs(args))
  })

  ipc.handle('miotsu:disconnect', async (_event, args?: unknown) => {
    const result = await service.disconnect(selectionArgs(args))
    if (result.ok) {
      notifyMiotsuPushConnectionChanged()
    }
    return result
  })

  ipc.handle('miotsu:verify', async (_event, args?: unknown) => {
    const selection = selectionArgs(args)
    const result = await service.verify(selection)
    if (result.ok) {
      notifyMiotsuPushConnectionChanged(selectionOf(result.verification.status))
    }
    return result
  })

  ipc.handle('miotsu:objective:list', async (_event, args?: unknown) => {
    return deps.listObjectives(objectiveListArgs(args))
  })

  ipc.handle('miotsu:objective:read', async (_event, args?: unknown) => {
    const objective = readObjectiveArg(args)
    if (objective === null) {
      return {
        ok: false,
        error: {
          code: 'invalid_request',
          message: 'A Miotsu objective id is required.'
        } satisfies MiotsuCredentialError
      }
    }
    return deps.readObjective({ objective, ...selectionArgs(args) })
  })

  ipc.handle('miotsu:push:status', async () => {
    return deps.pushStatus()
  })

  ipc.handle('miotsu:build:projects', async () => {
    return deps.buildProjects()
  })

  subscribePushStatus()
}

let pushSubscribed = false

function subscribePushStatus(): void {
  if (pushSubscribed) {
    return
  }
  pushSubscribed = true
  subscribeMiotsuPushStatus(() => {
    const push = getMiotsuPushService()
    if (push !== null) {
      void broadcastPushStatus(push)
    }
  })
}

async function broadcastPushStatus(push: MiotsuPushService): Promise<void> {
  const status = await push.status()
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send('miotsu:pushStatus', status)
    }
  }
}

function lazyMiotsuIpcDeps(): MiotsuIpcDeps {
  return {
    listObjectives: async (args) => {
      const service = await objectiveService()
      return service === null ? runtimeUnavailable() : service.list(args)
    },
    readObjective: async (args) => {
      const service = await objectiveService()
      return service === null ? runtimeUnavailable() : service.read(args)
    },
    buildProjects: async () => {
      const { mainProcessState } = await import('../../startup/main-process-state')
      const runtime = mainProcessState.core.runtime
      if (runtime === null) {
        return []
      }
      const { listBuildProjects } = await import('../../miotsu/build/miotsu-build-runtime-helpers')
      return listBuildProjects(runtime)
    },
    pushStatus: async () => {
      const { getMiotsuPushService } = await import('../../miotsu/push/miotsu-push-runtime')
      const push = getMiotsuPushService()
      return push === null
        ? {
            ok: true,
            status: {
              deliveryId: 'kairo-unavailable',
              displayName: 'Kairo desktop',
              state: 'disabled',
              connection: null,
              message: null,
              cursor: null,
              lastEventAt: null,
              lastRegisteredAt: null,
              builds: [],
              received: []
            }
          }
        : { ok: true, status: await push.status() }
    }
  }
}

async function objectiveService() {
  const [{ mainProcessState }, { getMiotsuObjectiveService }] = await Promise.all([
    import('../../startup/main-process-state'),
    import('../../miotsu/execution/miotsu-objective-scheduler')
  ])
  const runtime = mainProcessState.core.runtime
  if (runtime === null) {
    return null
  }
  return getMiotsuObjectiveService(runtime.parts.orchestration.getOrchestrationDb(), runtime)
}

function runtimeUnavailable(): { ok: false; error: MiotsuCredentialError } {
  return {
    ok: false,
    error: {
      code: 'transport',
      message: 'Kairo could not reach the runtime that owns this Miotsu connection.'
    }
  }
}

function connectArgs(
  value: unknown
): { ok: true; args: MiotsuConnectArgs } | { ok: false; error: MiotsuCredentialError } {
  if (!isRecord(value) || typeof value.baseUrl !== 'string' || typeof value.token !== 'string') {
    return {
      ok: false,
      error: { code: 'invalid_request', message: 'A Miotsu URL and token are required.' }
    }
  }
  return {
    ok: true,
    args: {
      baseUrl: value.baseUrl,
      token: value.token,
      ...(typeof value.account === 'string' ? { account: value.account } : {}),
      ...(typeof value.expiresAt === 'string' ? { expiresAt: value.expiresAt } : {}),
      ...(typeof value.allowLoopbackHttp === 'boolean'
        ? { allowLoopbackHttp: value.allowLoopbackHttp }
        : {}),
      ...(typeof value.confirmApiOrigin === 'boolean'
        ? { confirmApiOrigin: value.confirmApiOrigin }
        : {}),
      ...(typeof value.confirmAuthentication === 'boolean'
        ? { confirmAuthentication: value.confirmAuthentication }
        : {})
    }
  }
}

function statusArgs(value: unknown): MiotsuStatusArgs {
  return isRecord(value) && typeof value.account === 'string' ? { account: value.account } : {}
}

function selectionArgs(value: unknown): MiotsuSelectionArgs {
  if (!isRecord(value)) {
    return {}
  }
  return {
    ...(typeof value.installationId === 'string' ? { installationId: value.installationId } : {}),
    ...(typeof value.apiOrigin === 'string' ? { apiOrigin: value.apiOrigin } : {}),
    ...(typeof value.account === 'string' ? { account: value.account } : {})
  }
}

function selectionOf(value: {
  installationId: string
  apiOrigin: string
  account: string
}): MiotsuSelectionArgs {
  return {
    installationId: value.installationId,
    apiOrigin: value.apiOrigin,
    account: value.account
  }
}

function objectiveListArgs(value: unknown): MiotsuSelectionArgs & MiotsuObjectiveListFilters {
  const selection = selectionArgs(value)
  if (!isRecord(value)) {
    return selection
  }
  return {
    ...selection,
    ...(isObjectiveStatus(value.status) ? { status: value.status } : {}),
    ...(typeof value.updatedSince === 'string' ? { updatedSince: value.updatedSince } : {}),
    ...(typeof value.includeClosed === 'boolean' ? { includeClosed: value.includeClosed } : {}),
    ...optionalPositiveInteger('limit', value.limit),
    ...(typeof value.cursor === 'string' ? { cursor: value.cursor } : {}),
    ...optionalPositiveInteger('maxPages', value.maxPages),
    ...optionalPositiveInteger('maxItems', value.maxItems)
  }
}

function optionalPositiveInteger(
  key: 'limit' | 'maxPages' | 'maxItems',
  value: unknown
): Record<string, number> {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? { [key]: value }
    : {}
}

function readObjectiveArg(value: unknown): string | null {
  return isRecord(value) && typeof value.objective === 'string' && value.objective.length > 0
    ? value.objective
    : null
}

function isObjectiveStatus(value: unknown): value is MiotsuObjectiveStatus {
  return (
    value === 'available' ||
    value === 'claimed' ||
    value === 'executing' ||
    value === 'stale' ||
    value === 'completed' ||
    value === 'failed' ||
    value === 'cancelled'
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
