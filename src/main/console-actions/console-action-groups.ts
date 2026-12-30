import type { ConsoleGroup } from '../../../cloud/packages/connector-contract/src/console-action-messages'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'

// Each group's own switch, off until this computer's owner turns it on (ADR-0014).
const SWITCHES = {
  bots: 'consoleBotActionsEnabled',
  pulls: 'consolePullActionsEnabled'
} as const satisfies Record<ConsoleGroup, keyof GlobalSettings>

export const CONSOLE_GROUPS: readonly ConsoleGroup[] = ['bots', 'pulls']
export type ConsoleSwitches = Pick<GlobalSettings, (typeof SWITCHES)[ConsoleGroup]>

export const allowsConsole = (settings: ConsoleSwitches, group: ConsoleGroup): boolean =>
  settings[SWITCHES[group]] === true
