import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  changelogMentionsVersion,
  createKairoReleaseTag,
  isReleasePleaseMergeCommit
} from './create-release-tag.mjs'

const directories = []

function tempRepo() {
  const directory = mkdtempSync(join(tmpdir(), 'kairo-release-tag-'))
  directories.push(directory)
  execFileSync('git', ['init', '--quiet'], { cwd: directory })
  execFileSync('git', ['config', 'user.name', 'Kairo Test'], { cwd: directory })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: directory })
  writeFileSync(join(directory, 'package.json'), '{"version":"0.1.1"}\n')
  execFileSync('git', ['add', 'package.json'], { cwd: directory })
  execFileSync('git', ['commit', '--quiet', '-m', 'chore: release 0.1.1 (#70)'], {
    cwd: directory
  })
  return directory
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('recognises release-please squash and merge subjects only for the exact version', () => {
  expect(isReleasePleaseMergeCommit('chore: release 0.1.1 (#70)', '0.1.1')).toBe(true)
  expect(
    isReleasePleaseMergeCommit(
      'Merge pull request #70 from Studio-Saelix/release-please--branches--main\n\nchore: release 0.1.1',
      '0.1.1'
    )
  ).toBe(true)
  expect(isReleasePleaseMergeCommit('chore: release 0.1.10 (#70)', '0.1.1')).toBe(false)
  expect(isReleasePleaseMergeCommit('feat: not a release', '0.1.1')).toBe(false)
})

it('accepts the changelog heading release-please writes', () => {
  expect(changelogMentionsVersion('## [0.1.1](https://example.test) (2026-12-02)', '0.1.1')).toBe(
    true
  )
  expect(changelogMentionsVersion('## [0.1.0](https://example.test)', '0.1.1')).toBe(false)
})

it('creates an annotated Kairo tag once and leaves it untouched on rerun', () => {
  const cwd = tempRepo()
  const first = createKairoReleaseTag({
    version: '0.1.1',
    commitMessage: 'chore: release 0.1.1 (#70)',
    changelog: '## [0.1.1](https://example.test) (2026-12-02)',
    cwd
  })
  expect(first).toMatchObject({ created: true, tag: 'v0.1.1' })
  expect(
    execFileSync('git', ['cat-file', '-t', 'refs/tags/v0.1.1'], { cwd, encoding: 'utf8' })
  ).toBe('tag\n')
  expect(
    execFileSync('git', ['for-each-ref', 'refs/tags/v0.1.1', '--format=%(contents:subject)'], {
      cwd,
      encoding: 'utf8'
    })
  ).toBe('Kairo release 0.1.1\n')

  const second = createKairoReleaseTag({
    version: '0.1.1',
    commitMessage: 'chore: release 0.1.1 (#70)',
    changelog: '## [0.1.1](https://example.test)',
    cwd
  })
  expect(second).toMatchObject({ created: false, reason: 'already tagged' })
})

it('refuses to start automation before the initial v0.1.0 tag exists', () => {
  const cwd = tempRepo()
  expect(() =>
    createKairoReleaseTag({
      version: '0.1.0',
      commitMessage: 'chore: release 0.1.0 (#70)',
      changelog: '## [0.1.0](https://example.test)',
      cwd
    })
  ).toThrow(/tag the initial Kairo release with the manual flow/)
})

it('does not tag an ordinary merged pull request', () => {
  const cwd = tempRepo()
  const result = createKairoReleaseTag({
    version: '0.1.1',
    commitMessage: 'feat(vault): add a workspace (#70)',
    changelog: '## [0.1.1](https://example.test)',
    cwd
  })
  expect(result).toMatchObject({
    created: false,
    reason: 'HEAD is not a merged release pull request'
  })
})

it('refuses to move a tag that is not an annotated Kairo release tag', () => {
  const cwd = tempRepo()
  execFileSync('git', ['tag', 'v0.1.1'], { cwd })
  expect(() =>
    createKairoReleaseTag({
      version: '0.1.1',
      commitMessage: 'chore: release 0.1.1 (#70)',
      changelog: '## [0.1.1](https://example.test)',
      cwd
    })
  ).toThrow(/refusing to move or reuse it/)
})
