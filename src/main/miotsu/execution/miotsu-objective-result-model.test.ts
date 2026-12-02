import { describe, expect, it } from 'vitest'
import { parseMiotsuObjectiveRunResult } from './miotsu-objective-result-model'

const base = {
  issueId: 42,
  identifier: 'MKT-42',
  issueKind: 'code',
  repository: 'acme/miotsu',
  branch: 'feat/objective-endpoint',
  criteria: [{ criterion: 'Tests pass', verified: true }],
  tests: [{ name: 'unit', status: 'passed' }],
  review: { outcome: 'none' },
  completedAt: '2026-12-02T12:00:00Z',
  outcome: 'failed'
}

describe('Miotsu recorded evidence model', () => {
  it('accepts omitted optional PR, CI and limitation fields', () => {
    const parsed = parseMiotsuObjectiveRunResult(base)
    expect(parsed).not.toBeNull()
    expect(parsed?.prRefs).toBeUndefined()
    expect(parsed?.ciRefs).toBeUndefined()
    expect(parsed?.limitations).toBeUndefined()
    expect(parsed?.changedFiles).toBeUndefined()
    expect(parsed?.checks).toBeUndefined()
  })

  it('rejects an invalid optional value instead of dropping it', () => {
    expect(parseMiotsuObjectiveRunResult({ ...base, prRefs: [{ url: 'not-a-url' }] })).toBeNull()
    expect(parseMiotsuObjectiveRunResult({ ...base, ciRefs: ['not-a-url'] })).toBeNull()
    expect(parseMiotsuObjectiveRunResult({ ...base, ciRefs: [''] })).toBeNull()
    expect(parseMiotsuObjectiveRunResult({ ...base, changedFiles: [''] })).toBeNull()
    expect(
      parseMiotsuObjectiveRunResult({ ...base, checks: [{ name: 'unit', status: 'unknown' }] })
    ).toBeNull()
    expect(parseMiotsuObjectiveRunResult({ ...base, limitations: [''] })).toBeNull()
  })

  it('rejects explicit nulls for optional arrays instead of treating them as absent', () => {
    expect(parseMiotsuObjectiveRunResult({ ...base, prRefs: null })).toBeNull()
    expect(parseMiotsuObjectiveRunResult({ ...base, checks: null })).toBeNull()
    expect(parseMiotsuObjectiveRunResult({ ...base, ciRefs: null })).toBeNull()
    expect(parseMiotsuObjectiveRunResult({ ...base, changedFiles: null })).toBeNull()
  })

  it('keeps allowed empty criterion notes and test references', () => {
    const parsed = parseMiotsuObjectiveRunResult({
      ...base,
      criteria: [{ criterion: 'Tests pass', verified: true, note: '' }],
      tests: [{ name: 'unit', status: 'passed', ref: '' }],
      review: { outcome: 'approved', ref: 'review-123' }
    })
    expect(parsed?.criteria[0].note).toBe('')
    expect(parsed?.tests[0].ref).toBe('')
    expect(parsed?.review.ref).toBe('review-123')
  })

  it('keeps a recorded PR head and check evidence for verification', () => {
    const parsed = parseMiotsuObjectiveRunResult({
      ...base,
      prRefs: [
        {
          url: 'https://code.example.test/acme/miotsu/pull/17',
          number: 17,
          headSha: '8f14e45fceea167a5a36dedd4bea2543f3f3f3f3'
        }
      ],
      checks: [
        {
          name: 'unit',
          status: 'passed',
          headSha: '8f14e45fceea167a5a36dedd4bea2543f3f3f3f3',
          url: 'https://ci.example.test/runs/17'
        }
      ],
      changedFiles: ['src/main/app.ts'],
      ciRefs: ['https://ci.example.test/runs/17']
    })
    expect(parsed?.prRefs?.[0]?.headSha).toBe('8f14e45fceea167a5a36dedd4bea2543f3f3f3f3')
    expect(parsed?.checks?.[0]?.status).toBe('passed')
    expect(parsed?.changedFiles).toEqual(['src/main/app.ts'])
  })
})
