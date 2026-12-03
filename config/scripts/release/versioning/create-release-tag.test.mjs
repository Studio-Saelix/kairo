import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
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

function commitAll(cwd, message) {
  git(cwd, 'add', '.')
  git(cwd, 'commit', '--quiet', '-m', message)
  return git(cwd, 'rev-parse', 'HEAD')
}

function releaseRepo({ version = '0.1.1', followedByMerge = true } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'kairo-release-tag-'))
  directories.push(cwd)
  git(cwd, 'init', '--quiet')
  git(cwd, 'config', 'user.name', 'Kairo Test')
  git(cwd, 'config', 'user.email', 'test@example.com')
  write(cwd, 'package.json', `${JSON.stringify({ name: 'kairo', version: '0.1.0' })}\n`)
  write(cwd, MANIFEST, `${JSON.stringify({ '.': '0.1.0' })}\n`)
  const initial = commitAll(cwd, 'chore: initial')
  git(cwd, 'tag', '-a', 'v0.1.0', '-m', 'Kairo release 0.1.0', initial)

  write(cwd, 'package.json', `${JSON.stringify({ name: 'kairo', version })}\n`)
  write(cwd, MANIFEST, `${JSON.stringify({ '.': version })}\n`)
  write(cwd, CHANGELOG, `## [${version}](https://example.test) (2026-12-02)\n`)
  const release = commitAll(cwd, `chore: release ${version} (#80)`)
  if (followedByMerge) {
    write(cwd, 'README.md', 'later work\n')
    commitAll(cwd, 'fix: normal merge after the release pull request')
  }
  return { cwd, release, version }
}

function pullRequest(overrides = {}) {
  return {
    number: 80,
    title: 'chore: release 0.1.1',
    mergeCommitOid: null,
    headBranchName: 'release-please--branches--main',
    baseBranchName: 'main',
    headRepositoryFullName: 'Studio-Saelix/kairo',
    authorLogin: APP,
    mergedAt: '2026-12-02T00:00:00Z',
    ...overrides
  }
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
  const accepted = pullRequest({ mergeCommitOid: 'release-sha' })
  const options = {
    headRepository: 'Studio-Saelix/kairo',
    targetBranch: 'main',
    appAuthor: APP
  }
  expect(selectReleasePullRequests([accepted], options)).toEqual([accepted])
  for (const rejected of [
    pullRequest({
      mergeCommitOid: 'release-sha',
      headBranchName: 'release-please--branches--main--components--kairo'
    }),
    pullRequest({ mergeCommitOid: 'release-sha', headRepositoryFullName: 'someone/fork' }),
    pullRequest({ mergeCommitOid: 'release-sha', baseBranchName: 'release' }),
    pullRequest({ mergeCommitOid: 'release-sha', authorLogin: 'someone' })
  ]) {
    expect(selectReleasePullRequests([rejected], options)).toEqual([])
  }
})

it('tags the merged release pull request commit, not later main HEAD', () => {
  const { cwd, release, version } = releaseRepo()
  const head = git(cwd, 'rev-parse', 'HEAD')
  expect(head).not.toBe(release)

  const result = reconcileReleaseTag({
    repo: 'Studio-Saelix/kairo',
    targetBranch: 'main',
    appAuthor: APP,
    manifestPath: MANIFEST,
    changelogPath: CHANGELOG,
    cwd,
    listPullRequests: () => [pullRequest({ mergeCommitOid: release })]
  })

  expect(result).toMatchObject({ created: true, tag: `v${version}`, commit: release })
  expect(git(cwd, 'rev-parse', `refs/tags/v${version}^{commit}`)).toBe(release)
  expect(git(cwd, 'rev-parse', `refs/tags/v${version}^{commit}`)).not.toBe(head)
})

it('leaves a matching existing tag alone and refuses one that points elsewhere', () => {
  const { cwd, release, version } = releaseRepo()
  git(cwd, 'tag', '-a', `v${version}`, '-m', `Kairo release ${version}`, release)
  const result = reconcileReleaseTag({
    repo: 'Studio-Saelix/kairo',
    targetBranch: 'main',
    appAuthor: APP,
    manifestPath: MANIFEST,
    changelogPath: CHANGELOG,
    cwd,
    listPullRequests: () => [pullRequest({ mergeCommitOid: release })]
  })
  expect(result).toMatchObject({ created: false, reason: 'already tagged', commit: release })

  const other = releaseRepo()
  git(other.cwd, 'tag', '-a', `v${other.version}`, '-m', `Kairo release ${other.version}`, 'HEAD')
  expect(() =>
    reconcileReleaseTag({
      repo: 'Studio-Saelix/kairo',
      targetBranch: 'main',
      appAuthor: APP,
      manifestPath: MANIFEST,
      changelogPath: CHANGELOG,
      cwd: other.cwd,
      listPullRequests: () => [pullRequest({ mergeCommitOid: other.release })]
    })
  ).toThrow(/refusing to move it/)
})

it('fails closed when no merged App release pull request matches the manifest', () => {
  const { cwd } = releaseRepo()
  expect(() =>
    reconcileReleaseTag({
      repo: 'Studio-Saelix/kairo',
      targetBranch: 'main',
      appAuthor: APP,
      manifestPath: MANIFEST,
      changelogPath: CHANGELOG,
      cwd,
      listPullRequests: () => [pullRequest({ mergeCommitOid: 'missing', authorLogin: 'someone' })]
    })
  ).toThrow(/no merged release pull request/)
})

it('refuses to start automation before the initial v0.1.0 tag exists', () => {
  const { cwd } = releaseRepo({ version: '0.1.0' })
  git(cwd, 'tag', '-d', 'v0.1.0')
  expect(() =>
    createKairoReleaseTag({
      version: '0.1.0',
      authorizedCommit: null,
      changelog: '## [0.1.0](https://example.test)',
      cwd
    })
  ).toThrow(/tag the initial Kairo release with the manual flow/)
})

it('refuses to move a tag that is not an annotated Kairo release tag', () => {
  const { cwd, version } = releaseRepo()
  git(cwd, 'tag', `v${version}`, 'HEAD')
  expect(() =>
    createKairoReleaseTag({
      version,
      authorizedCommit: 'missing',
      changelog: `## [${version}](https://example.test)`,
      cwd
    })
  ).toThrow(/refusing to move or reuse it/)
})
