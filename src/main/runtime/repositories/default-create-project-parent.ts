import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  getDefaultWorkspaceDir,
  getHistoricalDefaultWorkspaceDir
} from '../../../shared/orca-profiles/constants'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'

/** Where Create project suggests new projects on this host. Ignores the seeded workspaceDir (treating it as user intent nests projects inside the worktree root) and repo-relative ones like .orca/worktrees, which name no folder until there is a repo. */
export function getDefaultCreateProjectParent(
  settings: Partial<Pick<GlobalSettings, 'workspaceDir'>>
): string {
  const home = homedir()
  const configured = (settings.workspaceDir ?? '').trim()
  const normalized = normalizeRuntimePathForComparison(configured)
  const isUntouchedDefault =
    normalized === normalizeRuntimePathForComparison(getDefaultWorkspaceDir(home)) ||
    normalized === normalizeRuntimePathForComparison(getHistoricalDefaultWorkspaceDir(home))
  if (configured && isAbsolute(configured) && !isUntouchedDefault) {
    return configured
  }
  return defaultProjectsDirectory(home)
}

export function defaultProjectsDirectory(home: string): string {
  return join(home, 'kairo', 'projects')
}
