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
})
