export {
  adoptMiotsuObjectiveIssueBinding,
  getMiotsuObjectiveIssueBinding,
  getMiotsuObjectiveIssueBindingByTask,
  listMiotsuObjectiveIssueBindings,
  setMiotsuObjectiveIssueGate,
  setMiotsuObjectiveIssuePaused,
  attachMiotsuObjectiveIssueBindingStore,
  type MiotsuObjectiveIssueBindingInput,
  type MiotsuObjectiveIssueBindingStoreMethods
} from './miotsu-objective-issue-binding-store'
export {
  getMiotsuObjectiveExecutionControl,
  adoptMiotsuObjectiveExecutionControl,
  updateMiotsuObjectiveExecutionControl,
  getMiotsuObjectiveExecutionSnapshot,
  attachMiotsuObjectiveExecutionControlStore,
  type MiotsuObjectiveExecutionControlStoreMethods
} from './miotsu-objective-execution-control-store'
export {
  getMiotsuObjectiveIssueEvidence,
  listMiotsuObjectiveIssueEvidence,
  setMiotsuObjectiveIssueEvidenceState,
  upsertMiotsuObjectiveIssueEvidence,
  attachMiotsuObjectiveEvidenceStore,
  type MiotsuObjectiveEvidenceRow,
  type MiotsuObjectiveEvidenceState,
  type MiotsuObjectiveEvidenceStoreMethods
} from './miotsu-objective-evidence-store'
export {
  incrementMiotsuObjectiveIssueAttempt,
  incrementMiotsuObjectiveIssueReviewAttempt,
  recordMiotsuObjectiveIssueReviewFailure,
  resetMiotsuObjectiveIssueReviewCycle,
  attachMiotsuObjectiveReviewAttemptStore,
  type MiotsuObjectiveReviewAttemptStoreMethods
} from './miotsu-objective-review-attempt-store'

import {
  attachMiotsuObjectiveIssueBindingStore,
  type MiotsuObjectiveIssueBindingStoreMethods
} from './miotsu-objective-issue-binding-store'
import {
  attachMiotsuObjectiveExecutionControlStore,
  type MiotsuObjectiveExecutionControlStoreMethods
} from './miotsu-objective-execution-control-store'
import {
  attachMiotsuObjectiveEvidenceStore,
  type MiotsuObjectiveEvidenceStoreMethods
} from './miotsu-objective-evidence-store'
import {
  attachMiotsuObjectiveReviewAttemptStore,
  type MiotsuObjectiveReviewAttemptStoreMethods
} from './miotsu-objective-review-attempt-store'

export type MiotsuObjectiveExecutionStoreMethods = MiotsuObjectiveIssueBindingStoreMethods &
  MiotsuObjectiveExecutionControlStoreMethods &
  MiotsuObjectiveEvidenceStoreMethods &
  MiotsuObjectiveReviewAttemptStoreMethods

export function attachMiotsuObjectiveExecutionStore(ctor: { prototype: object }): void {
  attachMiotsuObjectiveIssueBindingStore(ctor)
  attachMiotsuObjectiveExecutionControlStore(ctor)
  attachMiotsuObjectiveEvidenceStore(ctor)
  attachMiotsuObjectiveReviewAttemptStore(ctor)
}
