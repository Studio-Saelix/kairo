export {
  adoptMiotsuObjectiveIssueBinding,
  getMiotsuObjectiveIssueBinding,
  getMiotsuObjectiveIssueBindingByTask,
  listMiotsuObjectiveIssueBindings,
  setMiotsuObjectiveIssueGate,
  setMiotsuObjectiveIssuePaused,
  incrementMiotsuObjectiveIssueAttempt,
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

export type MiotsuObjectiveExecutionStoreMethods = MiotsuObjectiveIssueBindingStoreMethods &
  MiotsuObjectiveExecutionControlStoreMethods &
  MiotsuObjectiveEvidenceStoreMethods

export function attachMiotsuObjectiveExecutionStore(ctor: { prototype: object }): void {
  attachMiotsuObjectiveIssueBindingStore(ctor)
  attachMiotsuObjectiveExecutionControlStore(ctor)
  attachMiotsuObjectiveEvidenceStore(ctor)
}
