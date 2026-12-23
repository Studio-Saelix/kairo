import { join } from 'node:path'
import {
  applicationHomePath,
  kairoAgentHookFileName
} from '../../../../shared/app-lifecycle/identity/application-home'

export const MANAGED_HOOK_SCRIPTS_DIR_NAME = 'agent-hooks'

// Parallel Kairo instances must share one user-wide script path, apart from Kairo's.
export function getSharedManagedScriptPath(scriptFileName: string): string {
  return join(
    applicationHomePath(),
    MANAGED_HOOK_SCRIPTS_DIR_NAME,
    kairoAgentHookFileName(scriptFileName)
  )
}
