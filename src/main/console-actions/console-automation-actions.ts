import { createHash } from 'node:crypto'
import type { Automation } from '../../shared/automations/automation-definition'
import type { Bot } from '../../shared/bot-types'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import { getToneForAutomationRunStatus } from '../../shared/automation-last-run'
import {
  CONSOLE_ACTION_LIMITS,
  type ConsoleAction,
  type ConsoleAutomation
} from '../../../cloud/packages/connector-contract/src/console-action-messages'
import { refusedBecause, refusedSaying, type ConsoleOutcome } from '../lib/console-action-outcome'
import type { ConsoleRpc } from './console-action-rpc'
import { consoleScheduleOf, rruleOf } from './console-automation-schedule'

export type AutomationAction = Extract<ConsoleAction, { do: `automation.${string}` }>

export type ConsoleAutomationDeps = {
  rpc: ConsoleRpc
  automations: () => readonly Automation[]
  runs: (automationId: string) => readonly AutomationRun[]
  bot: (botId: string) => Pick<Bot, 'agent'> | undefined
  /** Stops what the agent does in the run's own chat. */
  stopChat: (sessionId: string) => Promise<boolean>
}

/** Its agent works in a chat that is this run's alone, so stopping there stops nothing else. */
export const canStopRun = (
  automation: Pick<Automation, 'bot' | 'reuseSession'>,
  run: Pick<AutomationRun, 'chatSessionId' | 'status' | 'handledInTurn'>
): boolean =>
  run.chatSessionId !== null &&
  !run.handledInTurn &&
  getToneForAutomationRunStatus(run.status) === 'running' &&
  (automation.bot ? automation.bot.runsIn === 'new' : !automation.reuseSession)

const opened = (automation: Automation): ConsoleAutomation => {
  const { name, prompt, rrule, dtstart, timezone } = automation
  const says = JSON.stringify([name, prompt, rrule, dtstart, timezone])
  return {
    name,
    instructions: prompt,
    schedule: consoleScheduleOf(automation),
    timezone,
    version: createHash('sha256').update(says).digest('hex')
  }
}

export async function runAutomationAction(
  deps: ConsoleAutomationDeps,
  action: AutomationAction,
  deliveryId: string
): Promise<ConsoleOutcome> {
  if (action.do === 'automation.create') {
    return create(deps, action, deliveryId)
  }
  const id = action.automationId
  const automation = deps.automations().find((entry) => entry.id === id)
  if (!automation) {
    // Deleting one that is gone leaves what was asked for.
    return action.do === 'automation.delete' ? { ok: true } : refusedBecause('not_found')
  }
  switch (action.do) {
    case 'automation.open':
      return automation.prompt.length > CONSOLE_ACTION_LIMITS.document
        ? refusedBecause('too_long')
        : { ok: true, answer: { automation: opened(automation) } }
    case 'automation.update':
      return update(deps, action, automation)
    case 'automation.pause':
      return deps.rpc('automation.update', { id, updates: { enabled: !action.paused } })
    case 'automation.run':
      return deps.rpc('automation.runNow', { id })
    case 'automation.stop':
      return stop(deps, automation, action.runId)
    case 'automation.delete':
      return deps.rpc('automation.delete', { id })
  }
}

async function create(
  deps: ConsoleAutomationDeps,
  action: Extract<AutomationAction, { do: 'automation.create' }>,
  deliveryId: string
): Promise<ConsoleOutcome> {
  const bot = deps.bot(action.botId)
  if (!bot) {
    return refusedBecause('not_found')
  }
  const rule = rruleOf(action.schedule)
  if ('error' in rule) {
    return refusedSaying('invalid', rule.error)
  }
  return deps.rpc('automation.create', {
    creationKey: `console:${deliveryId}`,
    name: action.name,
    prompt: action.instructions,
    agentId: bot.agent,
    bot: { botId: action.botId, runsIn: 'new', resultsTo: 'chat' },
    timezone: action.timezone,
    timezoneExplicit: true,
    rrule: rule.rrule,
    dtstart: Date.now()
  })
}

async function update(
  deps: ConsoleAutomationDeps,
  action: Extract<AutomationAction, { do: 'automation.update' }>,
  automation: Automation
): Promise<ConsoleOutcome> {
  const now = opened(automation)
  if (action.version !== now.version) {
    return refusedBecause('changed', { automation: now })
  }
  const rule = action.schedule ? rruleOf(action.schedule) : null
  if (rule && 'error' in rule) {
    return refusedSaying('invalid', rule.error)
  }
  return deps.rpc('automation.update', {
    id: automation.id,
    updates: {
      name: action.name,
      prompt: action.instructions,
      ...(action.timezone === automation.timezone
        ? {}
        : { timezone: action.timezone, timezoneExplicit: true }),
      ...(rule ? { rrule: rule.rrule, dtstart: Date.now() } : {})
    }
  })
}

async function stop(
  deps: ConsoleAutomationDeps,
  automation: Automation,
  runId: string
): Promise<ConsoleOutcome> {
  const run = deps.runs(automation.id).find((entry) => entry.id === runId)
  if (!run || getToneForAutomationRunStatus(run.status) !== 'running') {
    return refusedBecause('not_running')
  }
  if (!run.chatSessionId || !canStopRun(automation, run)) {
    return refusedSaying('invalid', 'This run can only be stopped in Kairo.')
  }
  return (await deps.stopChat(run.chatSessionId))
    ? deps.rpc('automation.cancelRun', { automationId: automation.id, runId })
    : refusedBecause('failed')
}
