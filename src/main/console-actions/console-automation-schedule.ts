// A schedule as the console's form has it, and as Kairo keeps it.
import type { Automation } from '../../shared/automations/automation-definition'
import { buildAutomationRrule } from '../../shared/automations/scheduling/automation-schedule-occurrences'
import { getAutomationScheduleInputError } from '../../shared/automations/scheduling/automation-schedule-parsing'
import { describeAutomationSchedule } from '../../shared/automations/scheduling/automation-schedules'
import { hasAutomationSchedule } from '../../shared/automation-event-triggers'
import type { ConsoleSchedule } from '../../../cloud/packages/connector-contract/src/console-action-messages'

export function consoleScheduleOf(
  automation: Pick<Automation, 'rrule' | 'dtstart'>
): ConsoleSchedule | null {
  if (!hasAutomationSchedule(automation)) {
    return null
  }
  const schedule = describeAutomationSchedule(automation.rrule)
  switch (schedule.kind) {
    case 'hourly':
      return { kind: 'hourly', minute: schedule.minute }
    case 'daily':
    case 'weekdays':
      return { kind: schedule.kind, hour: schedule.hour, minute: schedule.minute }
    case 'weekly':
      return {
        kind: 'weekly',
        day: schedule.dayOfWeek,
        hour: schedule.hour,
        minute: schedule.minute
      }
    case 'custom':
    case 'invalid':
      return { kind: 'custom', text: automation.rrule }
  }
}

/** The rule to save, or why Kairo can't read it. */
export function rruleOf(schedule: ConsoleSchedule): { rrule: string } | { error: string } {
  if (schedule.kind === 'custom') {
    const error = getAutomationScheduleInputError(schedule.text, 'Kairo can’t read this schedule.')
    return error ? { error } : { rrule: schedule.text }
  }
  return {
    rrule: buildAutomationRrule({
      preset: schedule.kind,
      hour: schedule.kind === 'hourly' ? 0 : schedule.hour,
      minute: schedule.minute,
      ...(schedule.kind === 'weekly' ? { dayOfWeek: schedule.day } : {})
    })
  }
}
