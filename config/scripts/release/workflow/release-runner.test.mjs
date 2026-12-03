import { expect, it } from 'vitest'
import { assertReleaseBranchBase, markReleaseSnapshot } from '../../../release-please/run.mjs'
import { extractReleaseSnapshot } from '../versioning/release-snapshot.mjs'

function githubWith(parent) {
  const updates = []
  const api = {
    octokit: {
      git: {
        async getRef() {
          return { data: { object: { sha: 'branch-commit' } } }
        },
        async getCommit() {
          return { data: { parents: parent ? [{ sha: parent }] : [] } }
        }
      },
      pulls: {
        updates,
        async update(payload) {
          updates.push(payload)
        }
      }
    }
  }
  return {
    repository: { owner: 'Studio-Saelix', repo: 'kairo' },
    updates,
    getGitHubApi() {
      return api
    }
  }
}

const pullRequests = [{ number: 80, headBranchName: 'release-please--branches--main' }]

it('accepts a release branch whose base is the notes snapshot', async () => {
  await expect(
    assertReleaseBranchBase({
      github: githubWith('event-sha'),
      pullRequests,
      headSha: 'event-sha'
    })
  ).resolves.toBeUndefined()
})

it('rejects a release branch built from a newer main commit than the notes snapshot', async () => {
  await expect(
    assertReleaseBranchBase({
      github: githubWith('newer-main'),
      pullRequests,
      headSha: 'event-sha'
    })
  ).rejects.toThrow(/not the notes snapshot/)
})

it('ignores a zero PR number', async () => {
  await expect(
    assertReleaseBranchBase({
      github: githubWith('newer-main'),
      pullRequests: [{ number: 0, headBranchName: 'release-please--branches--main' }],
      headSha: 'event-sha'
    })
  ).resolves.toBeUndefined()
})

it('writes the notes snapshot marker onto the release pull request', async () => {
  const github = githubWith('event-sha')
  await markReleaseSnapshot({
    github,
    pullRequests: [{ number: 80, body: 'notes\n' }],
    headSha: 'a'.repeat(40)
  })
  const update = github.updates[0]
  expect(extractReleaseSnapshot(update.body)).toBe('a'.repeat(40))
})
