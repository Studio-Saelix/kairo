import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  extractCommitOverride,
  filterKairoReleaseCommits,
  isReleaseAppPullRequest,
  latestKairoReleaseBoundary,
  normalizeKairoReleaseCommit,
  parsePullRequestNumber,
  readFirstParentCommits,
  replaceMergeSubject,
  selectLatestKairoTag
} from './kairo-commit-filter.mjs'

const context = { owner: 'Studio-Saelix', repo: 'kairo', targetBranch: 'main' }
const directories = []

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function commit(cwd, message, file = 'file.txt') {
  writeFileSync(join(cwd, file), `${message}\n`, { flag: 'a' })
  git(cwd, 'add', file)
  git(cwd, 'commit', '--quiet', '-m', message)
  return git(cwd, 'rev-parse', 'HEAD')
}

function repoWithSync() {
  const cwd = mkdtempSync(join(tmpdir(), 'kairo-first-parent-'))
  directories.push(cwd)
  git(cwd, 'init', '--quiet')
  git(cwd, 'branch', '-m', 'main')
  git(cwd, 'config', 'user.name', 'Kairo Test')
  git(cwd, 'config', 'user.email', 'test@example.com')
  const base = commit(cwd, 'chore: base')
  git(cwd, 'tag', '-a', 'v0.1.0', '-m', 'Kairo release 0.1.0')
  git(cwd, 'checkout', '--quiet', '-b', 'sync/upstream')
  const upstreamOne = commit(cwd, 'feat(upstream): one', 'upstream.txt')
  const upstreamTwo = commit(cwd, 'feat(upstream): two', 'upstream.txt')
  git(cwd, 'checkout', '--quiet', 'main')
  const kairo = commit(cwd, 'feat(vault): add a workspace')
  git(
    cwd,
    'merge',
    '--quiet',
    '--no-ff',
    'sync/upstream',
    '-m',
    'Merge pull request #58 from Studio-Saelix/sync/upstream'
  )
  const merge = git(cwd, 'rev-parse', 'HEAD')
  const after = commit(cwd, 'fix: after the sync')
  return { cwd, base, upstreamOne, upstreamTwo, kairo, merge, after }
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('reads only the first-parent Kairo line bounded by the peeled release tag', () => {
  const { cwd, base, upstreamOne, upstreamTwo, kairo, merge, after } = repoWithSync()
  const boundary = latestKairoReleaseBoundary(cwd)
  expect(boundary).toEqual({ tag: 'v0.1.0', sha: base })

  const commits = readFirstParentCommits(cwd, boundary)
  expect(commits.map((entry) => entry.sha)).toEqual([after, merge, kairo])
  expect(commits.map((entry) => entry.sha)).not.toContain(upstreamOne)
  expect(commits.map((entry) => entry.sha)).not.toContain(upstreamTwo)
})

it('fails closed when the release tag is missing or is not an ancestor of HEAD', () => {
  const empty = mkdtempSync(join(tmpdir(), 'kairo-no-tag-'))
  directories.push(empty)
  git(empty, 'init', '--quiet')
  git(empty, 'config', 'user.name', 'Kairo Test')
  git(empty, 'config', 'user.email', 'test@example.com')
  commit(empty, 'chore: no release tag')
  expect(() => latestKairoReleaseBoundary(empty)).toThrow(/no annotated Kairo release tag/)

  const { cwd } = repoWithSync()
  git(cwd, 'checkout', '--quiet', '-b', 'side')
  const side = commit(cwd, 'fix: side commit')
  git(cwd, 'checkout', '--quiet', 'main')
  git(cwd, 'tag', '-a', 'v0.2.0', '-m', 'Kairo release 0.2.0', side)
  expect(() => latestKairoReleaseBoundary(cwd)).toThrow(/not an ancestor/)
})

it('selects the highest annotated Kairo stable tag deterministically', () => {
  expect(selectLatestKairoTag(['v0.1.0', 'v0.2.0', 'v0.1.10'])).toBe('v0.2.0')
  expect(selectLatestKairoTag([])).toBeNull()
})

it('parses merge and squash pull request numbers', () => {
  expect(parsePullRequestNumber('Merge pull request #58 from Studio-Saelix/sync')).toBe(58)
  expect(parsePullRequestNumber('feat(vault): add a workspace (#70)')).toBe(70)
  expect(parsePullRequestNumber('chore: no pull request')).toBeNull()
})

it('keeps the commit body so breaking footers survive the title rewrite', () => {
  expect(
    replaceMergeSubject(
      'Merge pull request #72 from Studio-Saelix/breaking\n\nfeat: drop old protocol\n\nBREAKING CHANGE: old clients cannot connect',
      'feat: drop old protocol'
    )
  ).toBe('feat: drop old protocol\n\nBREAKING CHANGE: old clients cannot connect')
})

it('applies a verified pull request body override and ignores a fork override', () => {
  const body =
    '<!-- BEGIN_COMMIT_OVERRIDE -->\nfeat: documented override\n<!-- END_COMMIT_OVERRIDE -->'
  expect(extractCommitOverride(body)).toBe('feat: documented override')

  const base = {
    sha: 'merge-sha',
    message: 'Merge pull request #72 from Studio-Saelix/feature\n\nfeat: original title',
    pullRequest: {
      number: 72,
      title: 'feat: original title',
      body,
      mergeCommitOid: 'merge-sha',
      baseBranchName: 'main',
      headRepositoryFullName: 'Studio-Saelix/kairo',
      labels: [],
      files: []
    }
  }
  expect(normalizeKairoReleaseCommit(base, context).message).toBe('feat: documented override')
  expect(
    normalizeKairoReleaseCommit(
      {
        ...base,
        pullRequest: { ...base.pullRequest, headRepositoryFullName: 'someone/fork' }
      },
      context
    ).message
  ).toContain('feat: original title')
})

it('accepts only the exact App release branch, head repository, base and author', () => {
  const releasePullRequest = {
    headBranchName: 'release-please--branches--main',
    baseBranchName: 'main',
    headRepositoryFullName: 'Studio-Saelix/kairo',
    authorLogin: 'sencho-quartermaster[bot]'
  }
  const options = {
    headRepositoryFullName: 'Studio-Saelix/kairo',
    targetBranch: 'main',
    appAuthor: 'sencho-quartermaster[bot]'
  }
  expect(isReleaseAppPullRequest(releasePullRequest, options)).toBe(true)
  for (const rejected of [
    { ...releasePullRequest, headBranchName: 'release-please--branches--main--components--kairo' },
    { ...releasePullRequest, headBranchName: 'release-please--branches--main-copy' },
    { ...releasePullRequest, headRepositoryFullName: 'someone/fork' },
    { ...releasePullRequest, baseBranchName: 'release' },
    { ...releasePullRequest, authorLogin: 'someone' }
  ]) {
    expect(isReleaseAppPullRequest(rejected, options)).toBe(false)
  }
})

it('keeps a commit whose pull request association is absent or unverified', () => {
  const commits = filterKairoReleaseCommits(
    [
      { sha: 'direct', message: 'fix: direct commit' },
      { sha: 'forked', message: 'fix: fork commit', pullRequest: { headRepositoryFullName: 'x/y' } }
    ],
    context
  )
  expect(commits.map((entry) => entry.sha)).toEqual(['direct', 'forked'])
})
