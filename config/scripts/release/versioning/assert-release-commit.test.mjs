import { expect, it } from 'vitest'
import {
  BOOTSTRAP_TAG,
  assertAuthorizedReleaseCommit,
  isAuthorizedReleasePullRequest,
  isFirstParentCommit
} from './assert-release-commit.mjs'

const sha = 'release-sha'
const appAuthor = 'sencho-quartermaster[bot]'
const headRepository = 'Studio-Saelix/kairo'

function pullRequest(overrides = {}) {
  return {
    mergeCommitOid: sha,
    headBranchName: 'release-please--branches--main',
    baseBranchName: 'main',
    headRepositoryFullName: headRepository,
    authorLogin: appAuthor,
    mergedAt: '2026-12-03T00:00:00Z',
    ...overrides
  }
}

it('requires the release commit on the first-parent main line', () => {
  expect(isFirstParentCommit(['other', sha], sha)).toBe(true)
  expect(isFirstParentCommit(['other'], sha)).toBe(false)
  expect(() =>
    assertAuthorizedReleaseCommit({
      sha,
      tag: 'v0.2.0',
      firstParentShas: ['other'],
      pullRequests: [pullRequest()],
      appAuthor,
      headRepository
    })
  ).toThrow(/not on the first-parent/)
})

it('accepts only the exact merged App release pull request', () => {
  expect(isAuthorizedReleasePullRequest([pullRequest()], { sha, appAuthor, headRepository })).toBe(
    true
  )
  for (const rejected of [
    pullRequest({ authorLogin: 'someone' }),
    pullRequest({ headRepositoryFullName: 'someone/fork' }),
    pullRequest({ headBranchName: 'release-please--branches--main-copy' }),
    pullRequest({ baseBranchName: 'release' }),
    pullRequest({ mergeCommitOid: 'other-sha' }),
    pullRequest({ mergedAt: null })
  ]) {
    expect(isAuthorizedReleasePullRequest([rejected], { sha, appAuthor, headRepository })).toBe(
      false
    )
  }
})

it('rejects an unauthorized commit but allows the v0.1.0 bootstrap', () => {
  expect(() =>
    assertAuthorizedReleaseCommit({
      sha,
      tag: 'v0.2.0',
      firstParentShas: [sha],
      pullRequests: [pullRequest({ authorLogin: 'someone' })],
      appAuthor,
      headRepository
    })
  ).toThrow(/not the merged/)
  expect(
    assertAuthorizedReleaseCommit({
      sha,
      tag: BOOTSTRAP_TAG,
      firstParentShas: [sha],
      pullRequests: [],
      appAuthor,
      headRepository
    })
  ).toEqual({ bootstrap: true })
})
