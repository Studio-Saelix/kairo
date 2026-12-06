import type { MiotsuObjectiveRecord } from '../../../shared/miotsu/miotsu-objective-types'
import { admitMiotsuObjective } from '../../../shared/miotsu/miotsu-objective-scope'
import {
  checkMiotsuObjectiveExecutable,
  UNSUPPORTED_ADMISSION_CODES
} from './miotsu-objective-execution-constraints'

type Admission = Extract<ReturnType<typeof admitMiotsuObjective>, { ok: true }>

/** Scope, repository and executable-capability checks for one revision about to be claimed. */
export function checkClaimAdmission(
  objective: MiotsuObjectiveRecord,
  branch: string,
  executionTarget: 'interactive' | 'ci' | undefined,
  repository: string | undefined,
  capabilities: Parameters<typeof checkMiotsuObjectiveExecutable>[2]
):
  | Admission
  | {
      ok: false
      code: 'unsupported_capability' | 'objective_refused'
      message: string
      detail?: string
    } {
  const admission = admitMiotsuObjective(objective, executionTarget, {
    branch,
    ...(repository === undefined ? {} : { repository })
  })
  if (!admission.ok) {
    return {
      ok: false,
      code: UNSUPPORTED_ADMISSION_CODES.has(admission.code)
        ? 'unsupported_capability'
        : 'objective_refused',
      message: `Kairo refused this objective: ${admission.message}`,
      detail: admission.code
    }
  }
  const executable = checkMiotsuObjectiveExecutable(objective, branch, capabilities)
  if (!executable.ok) {
    return {
      ok: false,
      code: 'unsupported_capability',
      message: executable.message,
      detail: executable.code
    }
  }
  return admission
}
