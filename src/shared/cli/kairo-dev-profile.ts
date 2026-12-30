import { win32 } from 'node:path'
import {
  DEV_SHARED_PROFILE_DIRECTORY_NAME,
  DEV_WORKTREE_PROFILES_DIRECTORY_NAME
} from '../app-lifecycle/identity/product-identity'

export function isKairoDevProfile(env: NodeJS.ProcessEnv): boolean {
  const path = env.ORCA_USER_DATA_PATH
  if (!path) {
    return false
  }
  if (path === env.ORCA_DEV_USER_DATA_PATH) {
    return true
  }

  // Match the shared and per-worktree profiles from dev-instance-isolation on either separator.
  const name = win32.basename(path)
  return (
    name === DEV_SHARED_PROFILE_DIRECTORY_NAME ||
    (win32.basename(win32.dirname(path)) === DEV_WORKTREE_PROFILES_DIRECTORY_NAME &&
      /^[\da-f]{10}$/.test(name))
  )
}
