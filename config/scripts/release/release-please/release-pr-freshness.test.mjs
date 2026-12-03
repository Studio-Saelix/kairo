import { expect, it } from 'vitest'
import { extractReleaseSnapshot } from '../versioning/release-snapshot.mjs'
import {
  assertReleaseBranchBase,
  markReleaseSnapshot,
  withFreshReleaseBody
} from './release-pr-freshness.mjs'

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

it('renders a fresh body with one snapshot and the configured footer', () => {
  const body = [
    'notes',
    '',
    '<!-- kairo-release-snapshot: ' + 'a'.repeat(40) + ' -->',
    '',
    '<!-- kairo-release-snapshot: ' + 'b'.repeat(40) + ' -->',
    '',
    'This PR was generated with Release Please.'
  ].join('\n')
  expect(extractReleaseSnapshot(body)).toBeNull()
  const next = withFreshReleaseBody(body, 'c'.repeat(40), '## Performance\n\nNone, because test.')
  expect(next.match(/kairo-release-snapshot/g)).toHaveLength(1)
  expect(next).toContain(`kairo-release-snapshot: ${'c'.repeat(40)}`)
  expect(next.match(/## Performance/g)).toHaveLength(1)
  expect(next).not.toContain('a'.repeat(40))
  expect(next).not.toContain('b'.repeat(40))
  expect(
    withFreshReleaseBody(next, 'c'.repeat(40), '## Performance\n\nNone, because test.').match(
      /## Performance/g
    )
  ).toHaveLength(1)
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
