// How a bot's instructions name this app's Kairo CLI, and how Look around reads that name back.
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { ORCA_CLI_SHELL_LAUNCHER } from '#shared/cli/orca-cli-display-command'
import { CLI_COMMAND_NAME } from '#shared/app-lifecycle/identity/product-identity'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { thisAppPlainOrcaCliLauncher } from '../../cli/launchers/this-app-orca-cli-launcher'
import { BOT_CLI_PREFIX } from '../look-around/bot-look-around-shell-syntax'

// Windows shells don't expand the launcher's form.
export const BOT_ORCA_CLI =
  process.platform === 'win32' ? CLI_COMMAND_NAME : ORCA_CLI_SHELL_LAUNCHER

export type BotSessionPlace = Partial<
  Pick<AgentSessionRecord['location'], 'executionHostId' | 'wslDistro'>
>

/** Codex's command rules can't split a line whose program is quoted or expanded, so its local
 *  sessions get the plain path when there is one. */
export function botOrcaCliCommand(
  agent: string | undefined,
  place: BotSessionPlace | undefined
): string {
  const local = place?.executionHostId === LOCAL_EXECUTION_HOST_ID && !place.wslDistro
  return (agent === 'codex' && local && thisAppPlainOrcaCliLauncher()) || BOT_ORCA_CLI
}

/** `command` with either name a bot is given for this app's CLI read as `kairo`. Any other path,
 *  however like the launcher's, stays as written. */
export function withBareOrcaName(command: string): string {
  if (command.startsWith(BOT_CLI_PREFIX)) {
    return `${CLI_COMMAND_NAME} ${command.slice(BOT_CLI_PREFIX.length)}`
  }
  const launcher = thisAppPlainOrcaCliLauncher()
  return launcher && command.startsWith(`${launcher} `)
    ? `${CLI_COMMAND_NAME}${command.slice(launcher.length)}`
    : command
}
