import type {
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveIssueGateSnapshot,
  MiotsuObjectiveObservedEvidence,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'
import { unobservedObjectiveGateSnapshot } from './miotsu-objective-execution-dispatch'
import type { MiotsuObjectiveExecutionPorts } from './miotsu-objective-execution-ports'

/** A missing or failed observer yields an observation error, never the worker's own words. */
export async function observeObjectiveIssue(
  ports: MiotsuObjectiveExecutionPorts,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord,
  binding: MiotsuObjectiveIssueBinding
): Promise<MiotsuObjectiveIssueGateSnapshot> {
  if (ports.probe === undefined) {
    return unobservedObjectiveGateSnapshot(
      binding,
      `probe unavailable: no independent evidence source observed issue ${binding.issueId}.`
    )
  }
  try {
    return await ports.probe({ association, objective, binding, taskResult: null })
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return {
      issuePresent: true,
      repositoryState: 'unavailable',
      observationError: `probe failed: the repository observation for issue ${binding.issueId} could not be read (${detail}).`
    }
  }
}

/** A lost receipt reuses the verified observation; rejected evidence is fresh. */
export function reuseRecordedEvidence(
  recorded: {
    state: 'collected' | 'verified' | 'rejected'
    evidence: MiotsuObjectiveObservedEvidence | null
  } | null,
  observed: MiotsuObjectiveObservedEvidence | undefined
): MiotsuObjectiveObservedEvidence | undefined {
  if (observed === undefined || recorded?.evidence === null || recorded?.evidence === undefined) {
    return observed
  }
  if (recorded.state === 'rejected') {
    return observed
  }
  if (recorded.evidence.implementation?.headSha !== observed.implementation?.headSha) {
    return observed
  }
  return recorded.evidence
}
