import { describe, expect, it } from 'vitest'
import {
  admitMiotsuObjective,
  matchesRepositoryGlob,
  miotsuObjectiveAllowsPath
} from './miotsu-objective-scope'
import { objectiveFixture } from '../../main/miotsu/execution/miotsu-objective-test-fixture'

describe('Miotsu objective scope enforcement', () => {
  it('matches repository-relative globs with * inside a segment and ** across segments', () => {
    expect(matchesRepositoryGlob('src/**', 'src/main/app.ts')).toBe(true)
    expect(matchesRepositoryGlob('src/*.ts', 'src/app.ts')).toBe(true)
    expect(matchesRepositoryGlob('src/*.ts', 'src/deep/app.ts')).toBe(false)
    expect(matchesRepositoryGlob('**/*.md', 'docs/readme.md')).toBe(true)
    expect(matchesRepositoryGlob('src/**', '../src/app.ts')).toBe(false)
    expect(matchesRepositoryGlob('src/**', '/src/app.ts')).toBe(false)
    expect(matchesRepositoryGlob('src\\**', 'src\\main\\app.ts')).toBe(true)
    expect(matchesRepositoryGlob('C:\\src\\**', 'src/app.ts')).toBe(false)
    expect(matchesRepositoryGlob('src/**', 'C:/src/app.ts')).toBe(false)
  })

  it('refuses a path outside the repository allowlist', () => {
    const objective = objectiveFixture()
    expect(miotsuObjectiveAllowsPath(objective, 'acme/miotsu', 'src/main/app.ts')).toBe(true)
    expect(miotsuObjectiveAllowsPath(objective, 'acme/miotsu', 'README.md')).toBe(false)
    expect(miotsuObjectiveAllowsPath(objective, 'other/repo', 'src/main/app.ts')).toBe(false)
  })

  it('refuses an issue that is missing from the repository mapping', () => {
    const objective = objectiveFixture({
      requiredWork: [
        { issueId: 42, issueKind: 'code' },
        { issueId: 77, issueKind: 'code' }
      ]
    })
    const admission = admitMiotsuObjective(objective)
    expect(admission.ok).toBe(false)
    if (admission.ok) {
      return
    }
    expect(admission.code).toBe('issue_mapping')
  })

  it('refuses a CI target this build cannot serve instead of claiming it', () => {
    const objective = objectiveFixture({ executionTarget: { requested: 'ci' } })
    const admission = admitMiotsuObjective(objective)
    expect(admission.ok).toBe(false)
    if (admission.ok) {
      return
    }
    expect(admission.code).toBe('execution_target_unsupported')
  })

  it('keeps merge unauthorized even when the objective is otherwise admitted', () => {
    const admission = admitMiotsuObjective(objectiveFixture())
    expect(admission.ok).toBe(true)
    if (!admission.ok) {
      return
    }
    expect(admission.mayMerge).toBe(false)
  })

  it('does not let a local target choice replace the target Miotsu requested', () => {
    const objective = objectiveFixture({ executionTarget: { requested: 'ci' } })
    const admission = admitMiotsuObjective(objective, 'interactive')
    expect(admission.ok).toBe(false)
    if (admission.ok) {
      return
    }
    expect(admission.code).toBe('execution_target_unsupported')
  })

  it('refuses work it cannot order or merge before claiming it', () => {
    const prerequisites = admitMiotsuObjective(
      objectiveFixture({
        approvedPrerequisites: [
          { issueId: 42, approvedBy: 'user-7', approvedAt: '2026-12-02T08:00:00Z' }
        ]
      })
    )
    expect(prerequisites.ok).toBe(false)
    if (prerequisites.ok) {
      return
    }
    expect(prerequisites.code).toBe('prerequisite_unsupported')

    const merge = admitMiotsuObjective(
      objectiveFixture({
        merge: { authorized: true, method: 'squash', requiredChecks: [], requireReview: true }
      })
    )
    expect(merge.ok).toBe(false)
    if (merge.ok) {
      return
    }
    expect(merge.code).toBe('merge_unsupported')
  })

  it('rejects a work branch that is not a safe ref or that is the base branch', () => {
    const admission = admitMiotsuObjective(objectiveFixture(), undefined, {
      branch: 'main'
    })
    expect(admission.ok).toBe(false)
    if (admission.ok) {
      return
    }
    expect(admission.code).toBe('branch_invalid')
    expect(
      admitMiotsuObjective(objectiveFixture(), undefined, {
        branch: 'feat/../escape'
      }).ok
    ).toBe(false)
  })
})
