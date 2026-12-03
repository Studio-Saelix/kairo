import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  extractCommitOverride,
  filterKairoReleaseCommits,
  isOnFirstParentLine,
  isReleaseAppPullRequest,
  normalizeKairoReleaseCommit,
  parsePullRequestNumber,
  readFirstParentCommits,
  releaseBoundaryForManifest,
  replaceMergeSubject
} from './kairo-commit-filter.mjs'

const context = { owner: 'Studio-Saelix', repo: 'kairo', targetBranch: 'main' }
const MANIFEST = 'config/release-please/.release-please-manifest.json'
const directories = []

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function write(cwd, path, content) {
  mkdirSync(join(cwd, path, '..'), { recursive: true })
  writeFileSync(join(cwd, path), content)
}

function setVersion(cwd, version) {
  write(cwd, 'package.json', `${JSON.stringify({ name: 'kairo', version })}\n`)
  write(cwd, MANIFEST, `${JSON.stringify({ '.': version })}\n`)
}

function commitAll(cwd, message) {
  git(cwd, 'add', '.')
  git(cwd, 'commit', '--quiet', '-m', message)
  return git(cwd, 'rev-parse', 'HEAD')
}

function repoWithSync({ manifestVersion = '0.1.0' } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'kairo-first-parent-'))
  directories.push(cwd)
  git(cwd, 'init', '--quiet')
  git(cwd, 'branch', '-m', 'main')
  git(cwd, 'config', 'user.name', 'Kairo Test')
  git(cwd, 'config', 'user.email', 'test@example.com')
  setVersion(cwd, manifestVersion)
  const base = commitAll(cwd, 'chore: base')
  git(cwd, 'tag', '-a', 'v0.1.0', '-m', 'Kairo release 0.1.0', base)
  git(cwd, 'checkout', '--quiet', '-b', 'sync/upstream')
  write(cwd, 'upstream.txt', 'one\n')
  const upstreamOne = commitAll(cwd, 'feat(upstream): one')
  write(cwd, 'upstream.txt', 'two\n')
  const upstreamTwo = commitAll(cwd, 'feat(upstream): two')
  git(cwd, 'checkout', '--quiet', 'main')
  write(cwd, 'vault.txt', 'vault\n')
  const kairo = commitAll(cwd, 'feat(vault): add a workspace')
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
  write(cwd, 'after.txt', 'after\n')
  const after = commitAll(cwd, 'fix: after the sync')
  return { cwd, base, upstreamOne, upstreamTwo, kairo, merge, after }
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('reads only the first-parent Kairo line bounded by the exact manifest tag', () => {
  const { cwd, base, upstreamOne, upstreamTwo, kairo, merge, after } = repoWithSync()
  const boundary = releaseBoundaryForManifest({ manifestPath: MANIFEST, cwd })
  expect(boundary).toMatchObject({ tag: 'v0.1.0', sha: base, version: '0.1.0' })

  const commits = readFirstParentCommits(cwd, boundary)
  expect(commits.map((entry) => entry.sha)).toEqual([after, merge, kairo])
  expect(commits.map((entry) => entry.sha)).not.toContain(upstreamOne)
  expect(commits.map((entry) => entry.sha)).not.toContain(upstreamTwo)
  expect(commits.map((entry) => entry.files)).toEqual([
    ['after.txt'],
    ['upstream.txt'],
    ['vault.txt']
  ])
})

it('uses the manifest tag rather than a numerically higher tag elsewhere', () => {
  const { cwd } = repoWithSync()
  const side = git(
    cwd,
    'commit-tree',
    `${git(cwd, 'rev-parse', 'HEAD^{tree}')}`,
    '-p',
    'HEAD',
    '-m',
    'chore: side'
  )
  git(cwd, 'tag', '-a', 'v9.9.9', '-m', 'Kairo release 9.9.9', side)
  expect(releaseBoundaryForManifest({ manifestPath: MANIFEST, cwd }).tag).toBe('v0.1.0')
})

it('fails closed when the manifest tag is missing or is not on the first-parent line', () => {
  const { cwd } = repoWithSync()
  git(cwd, 'checkout', '--quiet', '-b', 'side')
  write(cwd, 'side.txt', 'side\n')
  const side = commitAll(cwd, 'fix: side commit')
  git(cwd, 'checkout', '--quiet', 'main')
  git(cwd, 'tag', '-a', 'v0.2.0', '-m', 'Kairo release 0.2.0', side)
  setVersion(cwd, '0.2.0')
  commitAll(cwd, 'chore: claim 0.2.0')
  expect(() => releaseBoundaryForManifest({ manifestPath: MANIFEST, cwd })).toThrow(
    /not on the first-parent line/
  )
  expect(isOnFirstParentLine(side, { cwd })).toBe(false)
})

it('fails closed when the manifest version has no annotated tag', () => {
  const { cwd } = repoWithSync({ manifestVersion: '0.3.0' })
  expect(() => releaseBoundaryForManifest({ manifestPath: MANIFEST, cwd })).toThrow(
    /no annotated Kairo tag/
  )
})

it('accepts the bootstrap tag shape where v0.1.0 predates the release manifest', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'kairo-bootstrap-'))
  directories.push(cwd)
  git(cwd, 'init', '--quiet')
  git(cwd, 'branch', '-m', 'main')
  git(cwd, 'config', 'user.name', 'Kairo Test')
  git(cwd, 'config', 'user.email', 'test@example.com')
  write(cwd, 'package.json', `${JSON.stringify({ name: 'kairo', version: '0.1.0' })}\n`)
  const base = commitAll(cwd, 'chore: bootstrap')
  git(cwd, 'tag', '-a', 'v0.1.0', '-m', 'Kairo release 0.1.0', base)
  write(cwd, MANIFEST, `${JSON.stringify({ '.': '0.1.0' })}\n`)
  commitAll(cwd, 'chore: add the release manifest')

  expect(releaseBoundaryForManifest({ manifestPath: MANIFEST, cwd })).toMatchObject({
    tag: 'v0.1.0',
    sha: base,
    version: '0.1.0'
  })
})

it('checks first-parent membership without buffering the whole SHA list', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'kairo-long-history-'))
  directories.push(cwd)
  git(cwd, 'init', '--quiet')
  const count = 28_000
  let stream = 'blob\nmark :1\ndata 2\nx\n'
  for (let index = 1; index <= count; index += 1) {
    stream += `commit refs/heads/main\nmark :${index + 1}\n`
    stream += 'author Kairo Test <test@example.com> 1700000000 +0000\n'
    stream += 'committer Kairo Test <test@example.com> 1700000000 +0000\n'
    stream += 'data 2\nc\n'
    if (index > 1) {
      stream += `from :${index}\n`
    }
    stream += 'M 100644 :1 f\n\n'
  }
  execFileSync('git', ['fast-import', '--quiet'], {
    cwd,
    input: stream,
    maxBuffer: 64 * 1024 * 1024
  })
  const head = git(cwd, 'rev-parse', 'refs/heads/main')
  expect(isOnFirstParentLine(head, { cwd, head: 'refs/heads/main' })).toBe(true)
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

it('applies a verified override and clears the body before release-please sees it', () => {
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
  const normalized = normalizeKairoReleaseCommit(base, context)
  expect(normalized.message).toBe('feat: documented override')
  expect(normalized.pullRequest.body).toBe('')
})

it('drops an unverified pull request association and its body entirely', () => {
  const normalized = normalizeKairoReleaseCommit(
    {
      sha: 'fork-merge',
      message: 'Merge pull request #73 from fork/feature\n\nchore: fork title',
      pullRequest: {
        number: 73,
        title: 'chore: fork title',
        body: '<!-- BEGIN_COMMIT_OVERRIDE -->\nfeat!: hostile override\n<!-- END_COMMIT_OVERRIDE -->',
        mergeCommitOid: 'fork-merge',
        baseBranchName: 'main',
        headRepositoryFullName: 'someone/fork',
        labels: [],
        files: []
      }
    },
    context
  )
  expect(normalized.pullRequest).toBeUndefined()
  expect(normalized.message).toContain('chore: fork title')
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
  expect(
    isReleaseAppPullRequest(
      {
        ...releasePullRequest,
        headBranchName: 'release-please--branches--main--components--kairo'
      },
      options
    )
  ).toBe(true)
  for (const rejected of [
    { ...releasePullRequest, headBranchName: 'release-please--branches--main--components--' },
    { ...releasePullRequest, headBranchName: 'release-please--branches--main-copy' },
    { ...releasePullRequest, headRepositoryFullName: 'someone/fork' },
    { ...releasePullRequest, baseBranchName: 'release' },
    { ...releasePullRequest, authorLogin: 'someone' }
  ]) {
    expect(isReleaseAppPullRequest(rejected, options)).toBe(false)
  }
})

it('keeps a commit whose pull request association is absent', () => {
  const commits = filterKairoReleaseCommits(
    [{ sha: 'direct', message: 'fix: direct commit' }],
    context
  )
  expect(commits.map((entry) => entry.sha)).toEqual(['direct'])
})
