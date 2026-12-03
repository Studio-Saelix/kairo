import { expect, it } from 'vitest'
import {
  filterKairoReleaseCommits,
  isKairoReleaseCommit,
  normalizeKairoReleaseCommit
} from './kairo-commit-filter.mjs'

const mergeCommit = {
  sha: 'main-merge',
  message:
    'Merge pull request #71 from Studio-Saelix/sync/upstream-v1.4.287\n\nchore(sync): sync upstream v1.4.287',
  pullRequest: {
    number: 71,
    title: 'chore(sync): sync upstream v1.4.287',
    mergeCommitOid: 'main-merge',
    body: ''
  }
}
const squashCommit = {
  sha: 'squash',
  message: 'feat(vault): add a workspace (#70)',
  pullRequest: {
    number: 70,
    title: 'feat(vault): add a workspace',
    mergeCommitOid: 'squash',
    body: ''
  }
}
const upstreamCommit = {
  sha: 'upstream',
  message: 'feat(upstream): add an upstream feature'
}
const syncBranchCommit = {
  sha: 'sync-branch',
  message: 'fix(conflict): resolve a sync conflict',
  pullRequest: {
    number: 71,
    title: 'chore(sync): sync upstream v1.4.287',
    mergeCommitOid: 'main-merge',
    body: ''
  }
}
const releaseTagCommit = { sha: 'tagged-release', message: 'chore: release 0.1.0' }

it('drops upstream and sync-branch commits while keeping one commit per Kairo pull request', () => {
  expect(
    filterKairoReleaseCommits(
      [mergeCommit, squashCommit, upstreamCommit, syncBranchCommit],
      new Set()
    ).map((commit) => commit.sha)
  ).toEqual(['main-merge', 'squash'])
})

it('keeps a release tag commit that predates the pull request flow', () => {
  expect(isKairoReleaseCommit(releaseTagCommit, new Set(['tagged-release']))).toBe(true)
  expect(isKairoReleaseCommit(releaseTagCommit, new Set())).toBe(false)
})

it('requires the commit to be the pull request merge commit, not just associated with it', () => {
  expect(isKairoReleaseCommit(syncBranchCommit, new Set())).toBe(false)
  expect(isKairoReleaseCommit(mergeCommit, new Set())).toBe(true)
})

it('gives release-please the pull request title for a merge commit, including a breaking marker', () => {
  expect(normalizeKairoReleaseCommit(mergeCommit, new Set())?.message).toBe(
    'chore(sync): sync upstream v1.4.287'
  )
  expect(
    normalizeKairoReleaseCommit(
      {
        sha: 'breaking-merge',
        message:
          'Merge pull request #72 from Studio-Saelix/breaking\n\nfeat!: drop the old protocol',
        pullRequest: {
          number: 72,
          title: 'feat!: drop the old protocol',
          mergeCommitOid: 'breaking-merge',
          body: ''
        }
      },
      new Set()
    )?.message
  ).toBe('feat!: drop the old protocol')
  expect(normalizeKairoReleaseCommit(squashCommit, new Set())?.message).toBe(
    'feat(vault): add a workspace (#70)'
  )
})
