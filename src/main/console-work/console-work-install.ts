import { KAIRO_CLOUD_CONFIGURED } from '../../shared/kairo-cloud-policy'
import type { ConnectorCloud } from '../connector-cloud/connector-cloud'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { consoleHostReader } from './console-work-host'
import { consoleWorkReader } from './console-work-read'
import { ConsoleWorkSync } from './console-work-sync'

/** Reports only to Kairo Cloud, never to another connector service a build may name. */
export function installConsoleWork(
  runtime: OrcaRuntimeService,
  store: Pick<RuntimeStore, 'getWorktreeMeta' | 'getGitHubCache' | 'getBots' | 'getRepos'>,
  cloud: ConnectorCloud,
  userDataPath: string
): () => void {
  if (!KAIRO_CLOUD_CONFIGURED) {
    return () => {}
  }
  const sync: ConsoleWorkSync = new ConsoleWorkSync({
    cloud: () => cloud,
    read: consoleWorkReader(runtime, store, () => sync.changed()),
    host: consoleHostReader(runtime, store, userDataPath)
  })
  const stops = [
    runtime.onClientEvent(
      (event) => {
        if (event.type === 'botsChanged') {
          sync.changed()
        }
      },
      { consumesTerminalSideEffects: false }
    ),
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
