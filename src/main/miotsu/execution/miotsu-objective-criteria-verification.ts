import type {
  MiotsuObjectiveEvidenceCheck,
  MiotsuObjectiveEvidenceCriterion,
  MiotsuObjectiveObservedTest
} from '../../../shared/miotsu/miotsu-objective-types'

/**
 * A criterion is verified only by an observed result that names it exactly. A script or check with
 * a similar name is a different observation; the gate refuses an unverified criterion. REQ-236.
 */
export function verifyObjectiveCriteria(input: {
  criteria: readonly string[]
  tests: readonly MiotsuObjectiveObservedTest[]
  checks: readonly MiotsuObjectiveEvidenceCheck[]
}): MiotsuObjectiveEvidenceCriterion[] {
  return [...new Set(input.criteria)].map((criterion) => {
    const normal = normalize(criterion)
    const test = input.tests.find(
      (entry) => entry.status === 'passed' && normalize(entry.command) === normal
    )
    if (test !== undefined) {
      return {
        criterion,
        verified: true,
        note: `Verified by the repository script "${test.command}".`
      }
    }
    const check = input.checks.find(
      (entry) => entry.status === 'passed' && normalize(entry.name) === normal
    )
    if (check !== undefined) {
      return {
        criterion,
        verified: true,
        note: `Verified by the observed check "${check.name}".`
      }
    }
    return {
      criterion,
      verified: false,
      note: `No observed script, test name or check matches "${criterion}" exactly.`
    }
  })
}

function normalize(value: string): string {
  return value.trim().toLowerCase()
}
