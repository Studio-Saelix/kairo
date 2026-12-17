// Shared profile state root: standard setups share `~/.kairo`, isolated profiles stay under `<userData>`.
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import {
  CLI_COMMAND_NAME,
  DEV_SHARED_PROFILE_DIRECTORY_NAME,
  PRODUCT_NAME
} from '../../shared/app-lifecycle/identity/product-identity'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'

export type ProfileStatePaths = {
  userData: string
  appData: string
  home: string
  xdgDataHome?: string
}

// A shared-home SSH server's per-machine data root, `~/.kairo-<machine key prefix>`.
const APPLICATION_HOME = `.${CLI_COMMAND_NAME}`
const MACHINE_DATA_ROOT = /^\.kairo-[a-f0-9]{8}$/u

function defaultAppDataPath(home: string): string {
  if (process.platform === 'darwin') {
    return join(home, 'Library', 'Application Support')
  }
  if (process.platform === 'win32') {
    return process.env.APPDATA || join(home, 'AppData', 'Roaming')
  }
  return process.env.XDG_CONFIG_HOME || join(home, '.config')
}

function resolveProfileStatePaths(userDataPath?: string): ProfileStatePaths {
  const home = homedir()
  const hasEnv = hasAppEnvironment()
  const userData =
    userDataPath ?? (hasEnv ? getCanonicalUserDataPath() : join(home, APPLICATION_HOME))
  const appData = hasEnv ? getAppEnvironment().getPath('appData') : defaultAppDataPath(home)
  return {
    userData,
    appData,
    home,
    xdgDataHome: process.env.XDG_DATA_HOME || undefined
  }
}

/** `~/.kairo` for every profile a real setup runs on (desktop, shared dev, orcad's defaults,
 *  shared-home servers), `<userData>` for any other data folder so isolated runs stay self-contained. */
export function profileStateRoot(paths: ProfileStatePaths = resolveProfileStatePaths()): string {
  // Case-folded: app.setName can recase a default profile's path on case-insensitive disks.
  const comparable = (path: string) => normalizeRuntimePathForComparison(path).toLowerCase()
  const userData = comparable(paths.userData)
  const standardProfiles = [
    join(paths.appData, PRODUCT_NAME),
    join(paths.appData, `${PRODUCT_NAME} Dev`),
    join(paths.appData, DEV_SHARED_PROFILE_DIRECTORY_NAME),
    join(paths.home, APPLICATION_HOME),
    ...(paths.xdgDataHome ? [join(paths.xdgDataHome, PRODUCT_NAME)] : [])
  ].map(comparable)
  const machineDataRoot =
    comparable(dirname(paths.userData)) === comparable(paths.home) &&
    MACHINE_DATA_ROOT.test(basename(userData))
  return standardProfiles.includes(userData) || machineDataRoot
    ? join(paths.home, APPLICATION_HOME)
    : paths.userData
}

/** Connector state folder: `~/.kairo/<connector>` on standard profiles, `<userData>/<connector>` otherwise. */
export function connectorStateFolder(
  connector: string,
  userDataPath?: string,
  paths?: Omit<ProfileStatePaths, 'userData'>
): string {
  const resolved = paths
    ? { ...paths, userData: userDataPath ?? join(paths.home, APPLICATION_HOME) }
    : resolveProfileStatePaths(userDataPath)
  return join(profileStateRoot(resolved), connector)
}
