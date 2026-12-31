import { KAIRO_CLOUD_CONFIGURED } from '../../shared/kairo-cloud-policy'
import type { ConnectorCloud } from '../connector-cloud/connector-cloud'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { onConsoleActed } from './console-work-acted'
import { consoleAutomationRecords } from './console-work-automations'
import { consoleHostReader } from './console-work-host'
import { consoleWorkReader } from './console-work-read'
import { ConsoleWorkSync } from './console-work-sync'

/** Reports only to Kairo Cloud, never to another connector service a build may name. */
export function installConsoleWork(
  runtime: OrcaRuntimeService,
  store: Pick<
    RuntimeStore,
    | 'getWorktreeMeta'
    | 'getGitHubCache'
    | 'getBots'
    | 'getRepo'
    | 'getRepos'
    | 'getProjects'
    | 'getSettings'
    | 'onSettingsChanged'
  > &
    Required<Pick<RuntimeStore, 'listAutomations' | 'listAutomationRuns'>>,
  cloud: ConnectorCloud,
  userDataPath: string
): () => void {
  if (!KAIRO_CLOUD_CONFIGURED) {
    return () => {}
  }
  const sync: ConsoleWorkSync = new ConsoleWorkSync({
    cloud: () => cloud,
    read: consoleWorkReader(runtime, store, () => sync.changed()),
    automations: () => consoleAutomationRecords(store),
    host: consoleHostReader(runtime, store, userDataPath)
  })
  const stops = [
    runtime.parts.events.clientEvents.on(
      (event) => {
        if (event.type === 'botsChanged' || event.type === 'automationsChanged') {
          sync.changed()
        }
      },
      { consumesTerminalSideEffects: false }
    ),
    store.onSettingsChanged?.(() => sync.changed()) ?? (() => {}),
    onConsoleActed(() => sync.changed()),
    cloud.onBack((why) => {
      if (why !== 'answered') {
        sync.retry()
      }
    })
  ]
  sync.changed()
  return () => {
    sync.stop()
    stops.forEach((stop) => stop())
  }
}
