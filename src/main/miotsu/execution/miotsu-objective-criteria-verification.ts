import type {
  MiotsuObjectiveEvidenceCheck,
  MiotsuObjectiveEvidenceCriterion,
  MiotsuObjectiveObservedTest
} from '../../../shared/miotsu/miotsu-objective-types'

/**
 * A criterion is verified only by a probe-run repository command that names it exactly, or by a
 * verification the probe explicitly recorded. A CI check comes from the worker's own commit, so its
 * name can be crafted to match a criterion; it is never proof. REQ-236.
 */
export function verifyObjectiveCriteria(input: {
  criteria: readonly string[]
  tests: readonly MiotsuObjectiveObservedTest[]
  checks?: readonly MiotsuObjectiveEvidenceCheck[]
  /** Criteria the probe itself verified beyond a repository command. */
  probeRecorded?: readonly string[]
}): MiotsuObjectiveEvidenceCriterion[] {
  const recorded = new Set((input.probeRecorded ?? []).map(normalize))
  return [...new Set(input.criteria)].map((criterion) => {
    const normal = normalize(criterion)
    const test = input.tests.find(
      (entry) => entry.status === 'passed' && normalize(entry.command) === normal
    )
    if (test !== undefined) {
      return {
        criterion,
        verified: true,
        note: `Verified by the probe-run repository command "${test.command}".`
      }
    }
    if (recorded.has(normal)) {
      return {
        criterion,
        verified: true,
        note: 'Verified by the probe and recorded with this observation.'
      }
    }
    const check = input.checks?.find(
      (entry) => entry.status === 'passed' && normalize(entry.name) === normal
    )
    return {
      criterion,
      verified: false,
      note:
        check === undefined
          ? `No probe-run command or recorded probe verification matches "${criterion}" exactly.`
          : `No probe-run command matches "${criterion}"; the CI check "${check.name}" is defined by the worker and cannot verify it.`
    }
  })
}

function normalize(value: string): string {
  return value.trim().toLowerCase()
}
