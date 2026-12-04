import { applicationHomePath } from '../../../shared/app-lifecycle/identity/application-home'
import type { MiotsuSelectionArgs } from '../../../shared/miotsu/miotsu-credential-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { Store } from '../../persistence/loading-store/store'
import { getMiotsuCredentialStore } from '../credentials/miotsu-service'
import { MiotsuPushService } from './miotsu-push-service'
import { MiotsuPushStore } from './miotsu-push-store'

let service: MiotsuPushService | null = null

export function getMiotsuPushService(): MiotsuPushService | null {
  return service
}

export function configureMiotsuPushService(next: MiotsuPushService | null): void {
  service = next
}

/** Connect and verify run in both IPC and RPC, so both call this after a successful result. */
export function notifyMiotsuPushConnectionChanged(selection: MiotsuSelectionArgs = {}): void {
  void service?.refresh(selection)
}

export type MiotsuPushStartupDeps = Readonly<{
  store: Pick<Store, 'getSettings' | 'onSettingsChanged'>
  runtime: Pick<OrcaRuntimeService, 'bots' | 'onBotsWritten'>
  registerCleanup: (cleanup: () => void) => void
}>

/** App start: register the delivery and open the stream once, then follow bot and name changes. */
export function startMiotsuPush(deps: MiotsuPushStartupDeps): MiotsuPushService {
  const next = new MiotsuPushService({
    credentialStore: getMiotsuCredentialStore(),
    pushStore: new MiotsuPushStore({ baseDirectory: applicationHomePath() }),
    getBots: () => deps.runtime.bots.list(),
    getMachineName: () => deps.store.getSettings().machineName
  })
  configureMiotsuPushService(next)
  next.start()
  const stopBots = deps.runtime.onBotsWritten(() => {
    void next.refresh()
  })
  const stopSettings = deps.store.onSettingsChanged((updates) => {
    if ('machineName' in updates) {
      void next.refresh()
    }
  })
  deps.registerCleanup(() => {
    stopBots()
    stopSettings()
    next.stop()
    if (service === next) {
      service = null
    }
  })
  return next
}
