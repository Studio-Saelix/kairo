import type { MiotsuStoredConnection } from '../../../shared/miotsu/miotsu-credential-types'
import type { MiotsuPushBuildEngine } from './miotsu-push-service-types'

/** The switch now refuses new work; whatever is already running must not keep writing. */
export function stopSelectedBuilds(
  engine: MiotsuPushBuildEngine | undefined,
  selected: MiotsuStoredConnection | null
): void {
  if (engine === undefined || selected === null) {
    return
  }
  void engine
    .stopRunningBuilds(
      selected,
      'Receive builds from Miotsu was turned off; Kairo stopped this build.'
    )
    .catch(() => undefined)
}
