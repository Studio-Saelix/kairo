#!/usr/bin/env node
// release-please creates lightweight tags by default and the guard rejects those. The release PR
// merge is the approval; this creates the annotated tag the guard and compatibility selector expect.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  KAIRO_RELEASE_TAG_SUBJECT_PREFIX,
  assertReleaseTagMatchesPackage
} from './assert-release-tag.mjs'

const ROOT = join(import.meta.dirname, '../../../..')
const PACKAGE_PATH = join(ROOT, 'package.json')
const CHANGELOG_PATH = join(ROOT, 'CHANGELOG.md')

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function isReleasePleaseMergeCommit(message, version) {
  if (!version) {
    return false
  }
  const pattern = new RegExp(
    `(?:^|\\n)chore: release v?${escapeRegExp(version)}(?:\\s*\\(#\\d+\\))?\\s*$`,
    'm'
  )
  return pattern.test((message ?? '').trim())
}

export function changelogMentionsVersion(changelog, version) {
  if (!version) {
    return false
  }
  const pattern = new RegExp(`^##\\s+\\[?v?${escapeRegExp(version)}\\]?(?:\\s|$|\\()`, 'm')
  return pattern.test(changelog ?? '')
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
}

function existingTag(tag, cwd) {
  try {
    const type = git(['cat-file', '-t', `refs/tags/${tag}`], cwd).trim()
    const subject = git(
      ['for-each-ref', `refs/tags/${tag}`, '--format=%(contents:subject)'],
      cwd
    ).trim()
    return { type, subject }
  } catch {
    return null
  }
}

export function createKairoReleaseTag({
  version,
  commitMessage,
  changelog,
  cwd = process.cwd(),
  createTag = (tag, subject) => {
    git(
      [
        '-c',
        'user.name=Kairo Release Automation',
        '-c',
        'user.email=41898282+github-actions[bot]@users.noreply.github.com',
        'tag',
        '-a',
        tag,
        '-m',
        subject
      ],
      cwd
    )
    return { created: true, tag }
  }
}) {
  const tag = assertReleaseTagMatchesPackage(`v${version}`, version)
  const existing = existingTag(tag, cwd)
  if (existing) {
    if (existing.type !== 'tag' || !existing.subject.startsWith(KAIRO_RELEASE_TAG_SUBJECT_PREFIX)) {
      throw new Error(
        `existing tag ${tag} is not an annotated "${KAIRO_RELEASE_TAG_SUBJECT_PREFIX}" tag; ` +
          'refusing to move or reuse it'
      )
    }
    return { created: false, tag, reason: 'already tagged' }
  }
  if (version === '0.1.0') {
    throw new Error(
      'v0.1.0 is not tagged; tag the initial Kairo release with the manual flow before enabling automation'
    )
  }
  if (!isReleasePleaseMergeCommit(commitMessage, version)) {
    return { created: false, tag, reason: 'HEAD is not a merged release pull request' }
  }
  if (!changelogMentionsVersion(changelog, version)) {
    throw new Error(
      `CHANGELOG.md has no section for ${version}; refusing to tag an incomplete release`
    )
  }
  createTag(tag, `${KAIRO_RELEASE_TAG_SUBJECT_PREFIX} ${version}`)
  return { created: true, tag, reason: 'release pull request merged' }
}

function writeOutput(result) {
  process.stdout.write(`created=${result.created}\n`)
  process.stdout.write(`tag=${result.tag}\n`)
  process.stdout.write(`reason=${result.reason}\n`)
}

function main() {
  const { version } = JSON.parse(readFileSync(PACKAGE_PATH, 'utf8'))
  const commitMessage = git(['log', '-1', '--format=%B'], ROOT)
  let changelog = ''
  try {
    changelog = readFileSync(CHANGELOG_PATH, 'utf8')
  } catch {
    // The release PR creates it; a missing file fails the version check below.
  }
  writeOutput(createKairoReleaseTag({ version, commitMessage, changelog, cwd: ROOT }))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main()
  } catch (error) {
    console.error(`[release-tag] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
