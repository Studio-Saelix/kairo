import { applicationHomePath } from '../../../shared/app-lifecycle/identity/application-home'
import type { MiotsuSelectionArgs } from '../../../shared/miotsu/miotsu-credential-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { Store } from '../../persistence/loading-store/store'
import { getMiotsuCredentialStore } from '../credentials/miotsu-service'
import { MiotsuPushService } from './miotsu-push-service'
import { MiotsuPushStore } from './miotsu-push-store'
import { createMiotsuBuildEngine } from '../build/miotsu-build-runtime'

let service: MiotsuPushService | null = null
let unsubscribeService: (() => void) | null = null
const statusListeners = new Set<() => void>()

export function getMiotsuPushService(): MiotsuPushService | null {
  return service
}

/** Listeners survive a service being created later, so early IPC calls still see health changes. */
export function subscribeMiotsuPushStatus(listener: () => void): () => void {
  statusListeners.add(listener)
  return () => statusListeners.delete(listener)
}

export function configureMiotsuPushService(next: MiotsuPushService | null): void {
  unsubscribeService?.()
  unsubscribeService = null
  service = next
  if (next !== null) {
    unsubscribeService = next.subscribe(() => {
      for (const listener of statusListeners) {
        listener()
      }
    })
  }
}

/** Connect and verify run in both IPC and RPC, so both call this after a successful result. */
export function notifyMiotsuPushConnectionChanged(selection: MiotsuSelectionArgs = {}): void {
  void service?.refresh(selection)
}

function notifyMiotsuPushStatusChanged(): void {
  for (const listener of statusListeners) {
    listener()
  }
}

function notifyMiotsuBuildChanged(): void {
  notifyMiotsuPushStatusChanged()
}

export type MiotsuPushStartupDeps = Readonly<{
  store: Pick<Store, 'getSettings' | 'onSettingsChanged'>
  runtime: OrcaRuntimeService
  registerCleanup: (cleanup: () => void) => void
}>

/** App start: register the delivery and open the stream once, then follow bot and name changes. */
export function startMiotsuPush(deps: MiotsuPushStartupDeps): MiotsuPushService {
  const buildEngine = createMiotsuBuildEngine({
    runtime: deps.runtime,
    store: deps.store,
    onChanged: () => notifyMiotsuBuildChanged()
  })
  const next = new MiotsuPushService({
    credentialStore: getMiotsuCredentialStore(),
    pushStore: new MiotsuPushStore({ baseDirectory: applicationHomePath() }),
    getBots: () => deps.runtime.parts.bots.records.list(),
    getMachineName: () => deps.store.getSettings().machineName,
    buildEngine
  })
  configureMiotsuPushService(next)
  next.start()
  const stopBots = deps.runtime.parts.bots.onBotsWritten(() => {
    void next.refresh()
  })
  const stopSettings = deps.store.onSettingsChanged((updates) => {
    if ('machineName' in updates) {
      void next.refresh()
    }
    if (
      'miotsuReceiveBuilds' in updates ||
      'miotsuBuildRepoIds' in updates ||
      'miotsuBuildRepositoryMappings' in updates
    ) {
      if (updates.miotsuReceiveBuilds === false) {
        next.stopRunningBuilds()
      }
      next.resumeBuilds()
      notifyMiotsuPushStatusChanged()
    }
  })
  deps.registerCleanup(() => {
    stopBots()
    stopSettings()
    next.stop()
    if (service === next) {
      configureMiotsuPushService(null)
    }
  })
  return next
}
