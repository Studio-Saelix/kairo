import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { releaseSnapshotMarker } from './release-snapshot.mjs'
import {
  changelogMentionsVersion,
  createKairoReleaseTag,
  reconcileReleaseTag,
  selectReleasePullRequests
} from './create-release-tag.mjs'

const directories = []
const MANIFEST = 'config/release-please/.release-please-manifest.json'
const CHANGELOG = 'docs/releases/CHANGELOG.md'
const APP = 'sencho-quartermaster[bot]'

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function write(cwd, path, content) {
  mkdirSync(join(cwd, path, '..'), { recursive: true })
  writeFileSync(join(cwd, path), content)
}

function setVersion(cwd, version, { changelog = true } = {}) {
  write(cwd, 'package.json', `${JSON.stringify({ name: 'kairo', version })}\n`)
  write(cwd, MANIFEST, `${JSON.stringify({ '.': version })}\n`)
  if (changelog) {
    write(cwd, CHANGELOG, `## [${version}](https://example.test) (2026-12-03)\n`)
  }
}

function commitAll(cwd, message) {
  git(cwd, 'add', '.')
  git(cwd, 'commit', '--quiet', '-m', message)
  return git(cwd, 'rev-parse', 'HEAD')
}

function baseRepo({ version = '0.1.0' } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'kairo-release-tag-'))
  directories.push(cwd)
  git(cwd, 'init', '--quiet')
  git(cwd, 'branch', '-m', 'main')
  git(cwd, 'config', 'user.name', 'Kairo Test')
  git(cwd, 'config', 'user.email', 'test@example.com')
  setVersion(cwd, version)
  const initial = commitAll(cwd, 'chore: initial')
  git(cwd, 'tag', '-a', 'v0.1.0', '-m', 'Kairo release 0.1.0', initial)
  return { cwd, initial }
}

function releaseMerge(cwd, { version = '0.1.1', stale = false, changelog = true } = {}) {
  write(cwd, 'feature.txt', `work ${version}\n`)
  commitAll(cwd, 'feat(vault): work after the previous release')
  const branch = `release-please--branches--main`
  git(cwd, 'checkout', '--quiet', '-b', branch)
  setVersion(cwd, version, { changelog })
  commitAll(cwd, `chore: release ${version} (#80)`)
  git(cwd, 'checkout', '--quiet', 'main')
  if (stale) {
    write(cwd, 'later.txt', 'landed after the branch was cut\n')
    commitAll(cwd, 'feat(api): land after the release branch was cut')
  }
  git(
    cwd,
    'merge',
    '--quiet',
    '--no-ff',
    branch,
    '-m',
    `Merge pull request #80 from Studio-Saelix/${branch}`
  )
  const release = git(cwd, 'rev-parse', 'HEAD')
  git(cwd, 'branch', '-D', branch)
  return release
}

function squashRelease(cwd, { version = '0.1.1', stale = false } = {}) {
  write(cwd, 'feature.txt', `squash work ${version}\n`)
  commitAll(cwd, 'feat(vault): work after the previous release')
  const branch = 'release-please--branches--main'
  git(cwd, 'checkout', '--quiet', '-b', branch)
  setVersion(cwd, version)
  commitAll(cwd, `chore: release ${version} (#80)`)
  git(cwd, 'checkout', '--quiet', 'main')
  if (stale) {
    write(cwd, 'later.txt', 'landed after the branch was cut\n')
    commitAll(cwd, 'feat(api): land after the release branch was cut')
  }
  git(cwd, 'merge', '--quiet', '--squash', '--no-edit', branch)
  git(cwd, 'commit', '--quiet', '-m', `chore: release ${version} (#80)`)
  const release = git(cwd, 'rev-parse', 'HEAD')
  git(cwd, 'branch', '-D', branch)
  return release
}

function rebaseRelease(cwd, { version = '0.1.1' } = {}) {
  write(cwd, 'feature.txt', `rebase work ${version}\n`)
  commitAll(cwd, 'feat(vault): work after the previous release')
  const branch = 'release-please--branches--main'
  git(cwd, 'checkout', '--quiet', '-b', branch)
  setVersion(cwd, version)
  commitAll(cwd, `chore: release ${version} (#80)`)
  const original = git(cwd, 'rev-parse', 'HEAD')
  git(cwd, 'checkout', '--quiet', 'main')
  git(cwd, 'cherry-pick', '--quiet', original)
  const release = git(cwd, 'rev-parse', 'HEAD')
  git(cwd, 'branch', '-D', branch)
  return release
}

function pullRequest(releaseCommit, overrides = {}) {
  return {
    number: 80,
    title: 'chore: release 0.1.1',
    mergeCommitOid: releaseCommit,
    headBranchName: 'release-please--branches--main',
    baseBranchName: 'main',
    headRepositoryFullName: 'Studio-Saelix/kairo',
    authorLogin: APP,
    mergedAt: '2026-12-03T00:00:00Z',
    ...overrides
  }
}

function snapshotBody(cwd, release) {
  return releaseSnapshotMarker(git(cwd, 'rev-parse', `${release}^1`))
}

function reconcile(cwd, release, overrides = {}) {
  return reconcileReleaseTag({
    repo: 'Studio-Saelix/kairo',
    targetBranch: 'main',
    appAuthor: APP,
    manifestPath: MANIFEST,
    changelogPath: CHANGELOG,
    cwd,
    listPullRequests: () => [pullRequest(release, { body: snapshotBody(cwd, release) })],
    ...overrides
  })
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('recognises the changelog heading release-please writes', () => {
  expect(changelogMentionsVersion('## [0.1.1](https://example.test) (2026-12-02)', '0.1.1')).toBe(
    true
  )
  expect(changelogMentionsVersion('## [0.1.0](https://example.test)', '0.1.1')).toBe(false)
})

it('requires the exact release branch, head repository, base and App author', () => {
  const accepted = pullRequest('release-sha')
  const options = {
    headRepository: 'Studio-Saelix/kairo',
    targetBranch: 'main',
    appAuthor: APP
  }
  expect(selectReleasePullRequests([accepted], options)).toEqual([accepted])
  const component = pullRequest('release-sha', {
    headBranchName: 'release-please--branches--main--components--kairo'
  })
  expect(selectReleasePullRequests([component], options)).toEqual([component])
  for (const rejected of [
    pullRequest('release-sha', {
      headBranchName: 'release-please--branches--main--components--'
    }),
    pullRequest('release-sha', { headRepositoryFullName: 'someone/fork' }),
    pullRequest('release-sha', { baseBranchName: 'release' }),
    pullRequest('release-sha', { authorLogin: 'someone' })
  ]) {
    expect(selectReleasePullRequests([rejected], options)).toEqual([])
  }
})

it('tags the release merge commit that introduced the version, not later main HEAD', () => {
  const { cwd } = baseRepo()
  const release = releaseMerge(cwd)
  write(cwd, 'readme.txt', 'later work\n')
  const head = commitAll(cwd, 'fix: normal merge after the release pull request')
  expect(head).not.toBe(release)

  const result = reconcile(cwd, release)
  expect(result).toMatchObject({ created: true, tag: 'v0.1.1', commit: release })
  expect(git(cwd, 'rev-parse', 'refs/tags/v0.1.1^{commit}')).toBe(release)
})

it('tags the merged 0.2.0 release pull request while newer commits sit above it', () => {
  const { cwd } = baseRepo()
  const release = releaseMerge(cwd, { version: '0.2.0' })
  write(cwd, 'after-release.txt', 'merged before main moved on\n')
  const newer = commitAll(cwd, 'fix(release): land after the 0.2.0 release pull request')
  expect(newer).not.toBe(release)

  expect(reconcile(cwd, release)).toMatchObject({
    created: true,
    tag: 'v0.2.0',
    commit: release
  })
  expect(git(cwd, 'rev-parse', 'refs/tags/v0.2.0^{commit}')).toBe(release)
  expect(git(cwd, 'rev-parse', 'refs/tags/v0.2.0^{commit}')).not.toBe(git(cwd, 'rev-parse', 'HEAD'))
})

it('tags the next 0.3.0 release after 0.2.0 with newer commits above both', () => {
  const { cwd } = baseRepo()
  const first = releaseMerge(cwd, { version: '0.2.0' })
  expect(reconcile(cwd, first)).toMatchObject({ tag: 'v0.2.0', commit: first })

  write(cwd, 'between-releases.txt', 'work between 0.2.0 and 0.3.0\n')
  commitAll(cwd, 'feat(vault): ship the next feature')
  const second = releaseMerge(cwd, { version: '0.3.0' })
  write(cwd, 'after-0.3.0.txt', 'main moves after the release\n')
  commitAll(cwd, 'fix(release): land after the 0.3.0 release pull request')

  expect(reconcile(cwd, second)).toMatchObject({
    created: true,
    tag: 'v0.3.0',
    commit: second
  })
  expect(git(cwd, 'rev-parse', 'refs/tags/v0.3.0^{commit}')).toBe(second)
})

it('refuses a release pull request that is behind main and would omit changes', () => {
  const { cwd } = baseRepo()
  const release = releaseMerge(cwd, { stale: true })
  expect(() => reconcile(cwd, release)).toThrow(/release pull request is behind main/)
})

it('checks the changelog at the release merge, not moving HEAD', () => {
  const { cwd } = baseRepo()
  const release = releaseMerge(cwd, { changelog: false })
  setVersion(cwd, '0.1.1')
  commitAll(cwd, 'docs: add the changelog after the release')
  expect(() => reconcile(cwd, release)).toThrow(/has no 0\.1\.1 section/)
})

it('tags a squash merged release commit with one parent', () => {
  const { cwd } = baseRepo()
  const release = squashRelease(cwd)
  expect(reconcile(cwd, release)).toMatchObject({ created: true, tag: 'v0.1.1', commit: release })
})

it('tags a rebase merged release commit whose PR reports no merge commit SHA', () => {
  const { cwd } = baseRepo()
  const release = rebaseRelease(cwd)
  expect(
    reconcile(cwd, release, {
      listPullRequests: () => [
        pullRequest(release, { mergeCommitOid: null, body: snapshotBody(cwd, release) })
      ]
    })
  ).toMatchObject({ created: true, tag: 'v0.1.1', commit: release })
})

it('rejects a stale squash merge whose parent is newer than its notes snapshot', () => {
  const { cwd } = baseRepo()
  const release = squashRelease(cwd, { stale: true })
  const branchBase = git(cwd, 'rev-parse', `${release}^1^`)
  expect(() =>
    reconcile(cwd, release, {
      listPullRequests: () => [pullRequest(release, { body: releaseSnapshotMarker(branchBase) })]
    })
  ).toThrow(/notes snapshot/)
})

it('rejects a release pull request whose notes snapshot is not its merge base', () => {
  const { cwd } = baseRepo()
  const release = releaseMerge(cwd)
  expect(() =>
    reconcile(cwd, release, {
      listPullRequests: () => [
        pullRequest(release, { body: releaseSnapshotMarker('0'.repeat(40)) })
      ]
    })
  ).toThrow(/notes snapshot/)
})

it('leaves a matching existing tag alone and refuses one that points elsewhere', () => {
  const { cwd } = baseRepo()
  const release = releaseMerge(cwd)
  git(cwd, 'tag', '-a', 'v0.1.1', '-m', 'Kairo release 0.1.1', release)
  expect(reconcile(cwd, release)).toMatchObject({
    created: false,
    reason: 'already tagged',
    commit: release
  })

  const other = baseRepo()
  const otherRelease = releaseMerge(other.cwd)
  write(other.cwd, 'later.txt', 'later main\n')
  commitAll(other.cwd, 'fix: later main commit')
  git(other.cwd, 'tag', '-a', 'v0.1.1', '-m', 'Kairo release 0.1.1', 'HEAD')
  expect(() => reconcile(other.cwd, otherRelease)).toThrow(/refusing to move it/)
})

it('does not accept an existing tag without the authorized release pull request', () => {
  const { cwd } = baseRepo()
  const release = releaseMerge(cwd)
  git(cwd, 'tag', '-a', 'v0.1.1', '-m', 'Kairo release 0.1.1', release)
  expect(() =>
    reconcile(cwd, release, {
      listPullRequests: () => [pullRequest(release, { authorLogin: 'someone' })]
    })
  ).toThrow(/refusing to tag/)
})

it('requires the version change to belong to the merged App release pull request', () => {
  const { cwd } = baseRepo()
  write(cwd, 'feature.txt', 'no release commit\n')
  commitAll(cwd, 'feat(api): no release commit')
  setVersion(cwd, '0.1.1')
  commitAll(cwd, 'chore: change version without a release pull request')
  const release = git(cwd, 'rev-parse', 'HEAD')
  expect(() => reconcile(cwd, release, { listPullRequests: () => [] })).toThrow(/refusing to tag/)
})

it('accepts the bootstrap v0.1.0 tag only when it is already on first-parent main', () => {
  const { cwd } = baseRepo({ version: '0.1.0' })
  expect(reconcile(cwd, 'deadbeef')).toMatchObject({ created: false, tag: 'v0.1.0' })

  git(cwd, 'tag', '-d', 'v0.1.0')
  expect(() => reconcile(cwd, 'deadbeef')).toThrow(/tag the initial Kairo release/)
})

it('refuses to move a tag that is not an annotated Kairo release tag', () => {
  const { cwd } = baseRepo()
  const release = releaseMerge(cwd)
  git(cwd, 'tag', 'v0.1.1', 'HEAD')
  expect(() =>
    createKairoReleaseTag({
      version: '0.1.1',
      authorizedCommit: release,
      changelog: '## [0.1.1](https://example.test)',
      cwd
    })
  ).toThrow(/refusing to move or reuse it/)
})
