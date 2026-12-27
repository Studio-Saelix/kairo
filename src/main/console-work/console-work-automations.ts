// This computer's automations as Kairo Cloud's console may show them (ADR-0012, ADR-0014): name, when
// it runs and how the last run went. What it tells the agent, and what a run wrote, never pass here.
import type { Automation } from '../../shared/automations/automation-definition'
import {
  getAutomationRunLastRunAt,
  type AutomationRun
} from '../../shared/automations/history/automation-run'
import { getAutomationRunRepoId } from '../../shared/automations/history/automation-run-identity'
import { formatAutomationSchedule } from '../../shared/automations/scheduling/automation-schedules'
import { shownNextRunAt } from '../../shared/automations/scheduling/automation-schedule-spread'
import {
  getToneForAutomationRunStatus,
  indexLatestAutomationRuns
} from '../../shared/automation-last-run'
import { hasAutomationSchedule } from '../../shared/automation-event-triggers'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { canStopRun } from '../console-actions/console-automation-actions'
import {
  WORK_LIMITS,
  type WorkAutomationRecord
} from '../../../cloud/packages/connector-contract/src/work-messages'
import { oneLine } from './console-work-records'

type AutomationStore = Pick<RuntimeStore, 'getRepos'> &
  Required<Pick<RuntimeStore, 'listAutomations' | 'listAutomationRuns'>>

const SOURCE_NAMES: Record<string, string> = {
  slack: 'Slack',
  linear: 'Linear',
  github: 'GitHub',
  discord: 'Discord',
  google: 'Google',
  gmail: 'Gmail',
  calendar: 'Google Calendar',
  webhook: 'Webhook'
}

const RUN_STATES = {
  running: 'running',
  succeeded: 'done',
  failed: 'failed',
  skipped: 'skipped',
  // A status this Kairo doesn't know, which a newer one wrote.
  unknown: 'done',
  never: 'done'
} as const

function lastRunOf(
  automation: Automation,
  run: AutomationRun
): NonNullable<WorkAutomationRecord['lastRun']> {
  return {
    id: run.id,
    // Kairo keeps a run that someone stopped as one that failed.
    state:
      run.errorCode === 'runCancelled'
        ? 'stopped'
        : RUN_STATES[getToneForAutomationRunStatus(run.status)],
    startedAt: getAutomationRunLastRunAt(run),
    ...(run.trigger === 'manual' ? { byHand: true as const } : {}),
    ...(canStopRun(automation, run) ? { canStop: true as const } : {})
  }
}

export function consoleAutomationRecords(
  store: AutomationStore,
  now = Date.now()
): WorkAutomationRecord[] {
  // A bot's one-time wait is a step of its own work, not something its owner set up.
  const automations = store.listAutomations().filter((automation) => !automation.once)
  if (automations.length === 0) {
    return []
  }
  const latest = indexLatestAutomationRuns(store.listAutomationRuns())
  const repos = new Map(store.getRepos().map((repo) => [repo.id, repo.displayName]))
  return automations.map((automation): WorkAutomationRecord => {
    const { bot, enabled } = automation
    const project = bot ? undefined : repos.get(getAutomationRunRepoId(automation))
    const run = latest.get(automation.id)
    const events = [
      ...new Set((automation.on ?? []).map(({ source }) => SOURCE_NAMES[source] ?? source))
    ]
    const scheduled = hasAutomationSchedule(automation)
    return {
      kind: 'automation',
      id: `automation:${automation.id}`,
      cause: bot ? { kind: 'bot', id: bot.botId } : { kind: 'person' },
      title: oneLine(automation.name, WORK_LIMITS.title) || 'Automation',
      state: enabled ? 'on' : 'paused',
      ...(bot ? { botId: bot.botId } : {}),
      ...(project ? { project: oneLine(project, WORK_LIMITS.title) } : {}),
      ...(scheduled
        ? { schedule: oneLine(formatAutomationSchedule(automation.rrule), WORK_LIMITS.title) }
        : {}),
      ...(events.length > 0 ? { events: events.slice(0, WORK_LIMITS.links) } : {}),
      ...(scheduled && enabled ? { nextRunAt: shownNextRunAt(automation.nextRunAt, now) } : {}),
      ...(run ? { lastRun: lastRunOf(automation, run) } : {}),
      changedAt: automation.updatedAt
    }
  })
}
