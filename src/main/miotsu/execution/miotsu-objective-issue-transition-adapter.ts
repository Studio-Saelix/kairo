import {
  openMiotsuObjective,
  selectionOf,
  type MiotsuObjectiveRuntime
} from './miotsu-objective-service-context'
import { transitionCompletedObjectiveIssue } from './miotsu-objective-issue-transition'
import type { MiotsuObjectiveExecutionPorts } from './miotsu-objective-execution-ports'

type TransitionInput = Parameters<NonNullable<MiotsuObjectiveExecutionPorts['transitionIssue']>>[0]

/** The default issue transition port; the runtime is read lazily because it is built after this port. */
export function transitionIssueThrough(getRuntime: () => MiotsuObjectiveRuntime) {
  return async (input: TransitionInput) => {
    const runtime = getRuntime()
    const opened = await openMiotsuObjective(runtime, selectionOf(input.association), 'read')
    if (!opened.ok) {
      return { ok: false as const, message: opened.error.message }
    }
    const transition =
      runtime.transitionIssue ??
      ((request) =>
        transitionCompletedObjectiveIssue(request.access, {
          issueId: request.issueId,
          principalId: request.principalId
        }))
    return transition({
      access: opened.access,
      issueId: input.issueId,
      principalId: input.principalId
    })
  }
}
