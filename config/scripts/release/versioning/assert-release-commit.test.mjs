import { expect, it } from 'vitest'
import {
  BOOTSTRAP_TAG,
  assertAuthorizedReleaseCommit,
  isAuthorizedReleasePullRequest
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
  expect(() =>
    assertAuthorizedReleaseCommit({
      sha,
      tag: 'v0.2.0',
      onFirstParent: false,
      pullRequests: [pullRequest()],
      appAuthor,
      headRepository
    })
  ).toThrow(/not on the first-parent/)
  expect(
    assertAuthorizedReleaseCommit({
      sha,
      tag: 'v0.2.0',
      onFirstParent: true,
      pullRequests: [pullRequest()],
      appAuthor,
      headRepository,
      firstParentOnly: true
    })
  ).toEqual({ bootstrap: false, firstParentOnly: true })
})

it('accepts the exact merged App release pull request for merge, squash and rebase', () => {
  expect(
    isAuthorizedReleasePullRequest(
      [pullRequest({ headBranchName: 'release-please--branches--main--components--kairo' })],
      { sha, appAuthor, headRepository }
    )
  ).toBe(true)
  for (const mergeCommitOid of [sha, null, 'last-rebased-commit']) {
    expect(
      isAuthorizedReleasePullRequest([pullRequest({ mergeCommitOid })], {
        sha,
        appAuthor,
        headRepository
      })
    ).toBe(true)
  }
  for (const rejected of [
    pullRequest({ authorLogin: 'someone' }),
    pullRequest({ headRepositoryFullName: 'someone/fork' }),
    pullRequest({ headBranchName: 'release-please--branches--main-copy' }),
    pullRequest({ baseBranchName: 'release' }),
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
      onFirstParent: true,
      pullRequests: [pullRequest({ authorLogin: 'someone' })],
      appAuthor,
      headRepository
    })
  ).toThrow(/not the merged/)
  expect(
    assertAuthorizedReleaseCommit({
      sha,
      tag: BOOTSTRAP_TAG,
      onFirstParent: true,
      pullRequests: [],
      appAuthor,
      headRepository
    })
  ).toEqual({ bootstrap: true })
})
