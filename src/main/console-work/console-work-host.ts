// What Kairo Cloud's console says of this computer itself (ADR-0013).
import {
  WORK_LIMITS,
  type WorkReport
} from '../../../cloud/packages/connector-contract/src/work-messages'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../shared/execution-host/execution-host'
import { listEnvironments } from '../../shared/remote-runtime/host-store/runtime-environment-store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  allowsConsole,
  CONSOLE_GROUPS,
  type ConsoleSwitches
} from '../console-actions/console-action-groups'
import { consoleToolsReader } from './console-work-tools'

export type ConsoleHost = NonNullable<WorkReport['host']>

export function consoleHostReader(
  runtime: Pick<OrcaRuntimeService, 'readMachineName'>,
  store: {
    getBots?: () => readonly unknown[]
    getSettings: () => ConsoleSwitches
    getRepos: () => readonly Parameters<typeof getRepoExecutionHostId>[0][]
  },
  userDataPath: string,
  tools = consoleToolsReader()
): () => Promise<ConsoleHost | null> {
  /** False only for a computer paired to a server with no bot or project of its own. */
  const runsWork = async (): Promise<boolean> =>
    (store.getBots?.() ?? []).length > 0 ||
    store
      .getRepos()
      .some((repo) => parseExecutionHostId(getRepoExecutionHostId(repo))?.kind !== 'runtime') ||
    (await listEnvironments(userDataPath)).length === 0
  return async () => {
    const name = runtime.readMachineName().trim().slice(0, WORK_LIMITS.title)
    return name
      ? {
          name,
          runsWork: await runsWork().catch(() => true),
          takesActions: allowsConsole(store.getSettings(), 'bots'),
          groups: CONSOLE_GROUPS.filter((group) => allowsConsole(store.getSettings(), group)),
          tools: await tools()
        }
      : null
  }
}
