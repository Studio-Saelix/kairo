import type {
  MiotsuObjectiveObservedEvidence,
  MiotsuObjectiveRunResult
} from '../../../shared/miotsu/miotsu-objective-types'

export function observedFromResult(
  result: MiotsuObjectiveRunResult,
  baseBranch: string
): MiotsuObjectiveObservedEvidence {
  return {
    observedAt: result.completedAt,
    issue: { present: true, identifier: result.identifier, state: 'open' },
    repository: {
      state: 'clean',
      baseBranch,
      ...(result.implementationSha === undefined ? {} : { headSha: result.implementationSha })
    },
    ...(result.implementationSha === undefined
      ? {}
      : {
          implementation: {
            branch: result.branch,
            headSha: result.implementationSha,
            changedFiles: result.changedFiles ?? [],
            prRefs: result.prRefs ?? []
          }
        }),
    checks: result.checks ?? [],
    tests: result.tests.map((test) => ({
      command: test.name,
      status: test.status,
      ...(test.ref === undefined ? {} : { outputRef: test.ref }),
      ...(result.implementationSha === undefined ? {} : { headSha: result.implementationSha })
    })),
    review: {
      verdict:
        result.review.outcome === 'approved'
          ? 'approve'
          : result.review.outcome === 'changes_requested'
            ? 'changes_requested'
            : 'none',
      ...(result.review.ref === undefined ? {} : { ref: result.review.ref }),
      findingsRecorded: true,
      findings: []
    },
    ...(result.mergeSha === undefined
      ? {}
      : {
          merge: {
            mergeSha: result.mergeSha,
            targetBranch: baseBranch,
            method: 'squash' as const,
            mergedAt: result.completedAt
          }
        }),
    criteria: result.criteria,
    limitations: result.limitations ?? []
  }
}
