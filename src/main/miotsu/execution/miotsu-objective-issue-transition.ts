import type { MiotsuIssue, MiotsuProjectCatalog } from '../../../shared/miotsu/miotsu-issue-types'
import type { MiotsuObjectiveIssueTransition } from '../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuReaderAccess } from '../issues/miotsu-issue-reference'
import { readMiotsuIssue, readMiotsuProject } from '../issues/miotsu-issue-reader'
import { transitionMiotsuIssue } from '../issues/writes/miotsu-issue-writes'

export type ObjectiveIssueTransitionResult =
  | { ok: true; transition: MiotsuObjectiveIssueTransition }
  | { ok: false; message: string }

/**
 * Transitions one completed issue through the Planning Profile with the completion's own
 * credential. The resulting state is read back from the response and recorded with the objective.
 */
export async function transitionCompletedObjectiveIssue(
  access: MiotsuReaderAccess,
  input: Readonly<{ issueId: number; principalId: string }>
): Promise<ObjectiveIssueTransitionResult> {
  const issue = await readMiotsuIssue(access, String(input.issueId))
  if (!issue.ok) {
    return {
      ok: false,
      message: `issue transition unavailable: Miotsu did not return issue ${input.issueId} (${issue.error.message}).`
    }
  }
  const project = await readProjectFor(access, issue.value)
  const target = completedState(project)
  if (target === null) {
    return {
      ok: false,
      message: `issue transition unavailable: the project has no completed state for issue ${input.issueId}.`
    }
  }
  if (issue.value.stateId === target.id) {
    return {
      ok: true,
      transition: {
        issueId: input.issueId,
        identifier: issue.value.identifier,
        fromStateId: issue.value.stateId,
        toStateId: target.id,
        stateId: issue.value.stateId,
        stateName: target.name,
        transitionedAt: new Date().toISOString()
      }
    }
  }
  const transitioned = await transitionMiotsuIssue(access, {
    issue: String(input.issueId),
    toStateId: target.id,
    comment: `Completed by Kairo for principal ${input.principalId}.`
  })
  if (!transitioned.ok) {
    return {
      ok: false,
      message: `issue transition refused: ${transitioned.error.message}`
    }
  }
  const resulting = transitioned.value
  return {
    ok: true,
    transition: {
      issueId: input.issueId,
      identifier: resulting.identifier,
      fromStateId: issue.value.stateId,
      toStateId: target.id,
      stateId: resulting.stateId,
      stateName:
        project?.states.find((state) => state.id === resulting.stateId)?.name ?? target.name,
      transitionedAt: new Date().toISOString()
    }
  }
}

async function readProjectFor(
  access: MiotsuReaderAccess,
  issue: MiotsuIssue
): Promise<MiotsuProjectCatalog | null> {
  const reference = issue.projectRef ?? issue.projectKey
  if (reference === null) {
    return null
  }
  const project = await readMiotsuProject(access, reference)
  return project.ok ? project.value : null
}

/** Planning Profile states carry no type, so completion is the usual terminal name. */
function completedState(
  project: MiotsuProjectCatalog | null
): Readonly<{ id: string; name: string }> | null {
  return (
    project?.states.find((state) =>
      /(^|[\s_-])(done|completed?|closed|shipped|resolved|finished)([\s_-]|$)/i.test(state.name)
    ) ?? null
  )
}
