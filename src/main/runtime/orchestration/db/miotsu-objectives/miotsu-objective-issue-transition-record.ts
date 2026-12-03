import type { MiotsuObjectiveIssueTransition } from '../../../../../shared/miotsu/miotsu-objective-execution-types'

/** One transition is appended to a Task's result; it is stored as JSON on the binding and control. */
export function readMiotsuObjectiveIssueTransition(
  value: string | null
): MiotsuObjectiveIssueTransition | null {
  if (value === null) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(value)
    return isMiotsuObjectiveIssueTransition(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function isMiotsuObjectiveIssueTransition(
  entry: unknown
): entry is MiotsuObjectiveIssueTransition {
  return (
    typeof entry === 'object' &&
    entry !== null &&
    'issueId' in entry &&
    typeof entry.issueId === 'number' &&
    'toStateId' in entry &&
    typeof entry.toStateId === 'string' &&
    'stateId' in entry &&
    typeof entry.stateId === 'string' &&
    'transitionedAt' in entry &&
    typeof entry.transitionedAt === 'string'
  )
}
