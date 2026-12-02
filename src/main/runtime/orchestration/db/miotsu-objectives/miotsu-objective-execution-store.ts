export {
  adoptMiotsuObjectiveIssueBinding,
  getMiotsuObjectiveIssueBinding,
  getMiotsuObjectiveIssueBindingByTask,
  listMiotsuObjectiveIssueBindings,
  setMiotsuObjectiveIssueGate,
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

import {
  attachMiotsuObjectiveIssueBindingStore,
  type MiotsuObjectiveIssueBindingStoreMethods
} from './miotsu-objective-issue-binding-store'
import {
  attachMiotsuObjectiveExecutionControlStore,
  type MiotsuObjectiveExecutionControlStoreMethods
} from './miotsu-objective-execution-control-store'

export type MiotsuObjectiveExecutionStoreMethods = MiotsuObjectiveIssueBindingStoreMethods &
  MiotsuObjectiveExecutionControlStoreMethods

export function attachMiotsuObjectiveExecutionStore(ctor: { prototype: object }): void {
  attachMiotsuObjectiveIssueBindingStore(ctor)
  attachMiotsuObjectiveExecutionControlStore(ctor)
}
