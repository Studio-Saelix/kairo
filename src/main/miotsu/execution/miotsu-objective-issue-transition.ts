import type { MiotsuIssue, MiotsuProjectCatalog } from '../../../shared/miotsu/miotsu-issue-types'
import type { MiotsuObjectiveIssueTransition } from '../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuReaderAccess } from '../issues/miotsu-issue-reference'
import { readMiotsuIssue, readMiotsuProject } from '../issues/miotsu-issue-reader'
import { transitionMiotsuIssue } from '../issues/writes/miotsu-issue-writes'

export type ObjectiveIssueTransitionResult =
  | { ok: true; transition: MiotsuObjectiveIssueTransition }
  | { ok: false; message: string }

/** One retry covers a transient provider or lock failure; a duplicate evaluation never moves an issue twice. */
export async function retryObjectiveIssueTransition(
  run: () => Promise<ObjectiveIssueTransitionResult>
): Promise<ObjectiveIssueTransitionResult> {
  const first = await run()
  if (first.ok) {
    return first
  }
  await new Promise((resolve) => setTimeout(resolve, 100))
  return run()
}

export const MIOTSU_PLANNING_TRANSITION_SCOPE = 'issue:transition'

export type ObjectiveTransitionCapability =
  | { ok: true }
  | { ok: false; code: 'planning_profile_missing' | 'planning_scope_missing'; message: string }

/**
 * Completion moves every required issue to the project's completed state. That write needs the
 * Planning Profile and its transition scope, so a claim is refused before any work starts rather
 * than discovering the missing scope after Miotsu already reports the objective complete.
 */
export function checkObjectiveTransitionCapability(input: {
  scopes: readonly string[]
  planningProfilePresent: boolean
}): ObjectiveTransitionCapability {
  if (!input.planningProfilePresent) {
    return {
      ok: false,
      code: 'planning_profile_missing',
      message:
        'planning_profile_missing: Miotsu does not advertise the Planning Profile, so a completed issue cannot be moved. Enable the Planning Profile before claiming; no work is started.'
    }
  }
  if (!input.scopes.includes(MIOTSU_PLANNING_TRANSITION_SCOPE)) {
    return {
      ok: false,
      code: 'planning_scope_missing',
      message: `planning_scope_missing: the Miotsu token does not grant ${MIOTSU_PLANNING_TRANSITION_SCOPE}, so a completed issue cannot be moved to its completed state. Reconnect with a token that grants ${MIOTSU_PLANNING_TRANSITION_SCOPE} before claiming; no work is started.`
    }
  }
  return { ok: true }
}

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
  const target = resolveCompletedProjectState(project)
  if (target === null) {
    return {
      ok: false,
      message: `issue transition unavailable: the project has no state with stateType completed, so issue ${input.issueId} cannot be moved. Kairo does not guess a completed column by name; add a completed state in Miotsu.`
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

/** Completion is the project's `stateType = completed` column; a display name is never the key. */
export function resolveCompletedProjectState(
  project: MiotsuProjectCatalog | null
): Readonly<{ id: string; name: string }> | null {
  const state = project?.states.find((entry) => entry.stateType?.toLowerCase() === 'completed')
  return state === undefined ? null : { id: state.id, name: state.name }
}
