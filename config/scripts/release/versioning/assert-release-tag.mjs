#!/usr/bin/env node
// Fails a release before any build or signature when the tag, package version, tag annotation or checkout disagree.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = join(import.meta.dirname, '../../../..')
const PACKAGE_PATH = join(ROOT, 'package.json')
const POLICY_PATH = join(ROOT, 'src/shared/app-lifecycle/identity/kairo-version-policy.json')

export const KAIRO_RELEASE_TAG_SUBJECT_PREFIX = 'Kairo release'

function readPolicy() {
  return JSON.parse(readFileSync(POLICY_PATH, 'utf8'))
}

export function isReservedUpstreamVersion(version, reservedLine) {
  const match = /^v?(\d+)\.(\d+)\.\d+/.exec((version ?? '').trim())
  return (
    match !== null &&
    Number(match[1]) === reservedLine.major &&
    Number(match[2]) === reservedLine.minor
  )
}

export function assertReleaseTagMatchesPackage(tag, packageVersion, policy = readPolicy()) {
  const normalized = (tag ?? '').trim()
  if (!normalized) {
    throw new Error('release tag is missing')
  }
  if (!/^v\d+\.\d+\.\d+$/.test(normalized)) {
    throw new Error(`release tag must be vX.Y.Z, found ${normalized}`)
  }
  const versionMatch = /^v?(\d+)\.(\d+)\.\d+/.exec((packageVersion ?? '').trim())
  if (versionMatch === null) {
    throw new Error(`package.json version must be X.Y.Z, found ${packageVersion}`)
  }
  const reservedLine = policy.versionReset.upstreamReservedLine
  if (isReservedUpstreamVersion(packageVersion, reservedLine)) {
    throw new Error(
      `package.json version ${packageVersion} is inside the reserved inherited upstream ` +
        `${reservedLine.major}.${reservedLine.minor}.x line; choose a Kairo version outside that line`
    )
  }
  const kairoLineMajor = policy.kairoLine.major
  if (Number(versionMatch[1]) !== kairoLineMajor) {
    throw new Error(
      `package.json version ${packageVersion} is outside Kairo line ${kairoLineMajor}.x; ` +
        'update the version policy before releasing a new major'
    )
  }
  const expected = `v${packageVersion}`
  if (normalized !== expected) {
    throw new Error(
      `release tag ${normalized} does not match package.json version ${packageVersion}; expected ${expected}`
    )
  }
  return expected
}

export function assertKairoReleaseAnnotation(tag, tagType, subject) {
  if (tagType !== 'tag') {
    throw new Error(
      `release tag ${tag} must be an annotated tag with a message starting with ` +
        `"${KAIRO_RELEASE_TAG_SUBJECT_PREFIX}", found a lightweight tag`
    )
  }
  if (!(subject ?? '').trim().startsWith(KAIRO_RELEASE_TAG_SUBJECT_PREFIX)) {
    throw new Error(
      `release tag ${tag} must have an annotated message starting with ` +
        `"${KAIRO_RELEASE_TAG_SUBJECT_PREFIX}"`
    )
  }
}

export function assertHeadMatchesTag(tag, headCommit, tagCommit) {
  if (headCommit !== tagCommit) {
    throw new Error(
      `checked-out HEAD ${headCommit} is not release tag ${tag} (${tagCommit}); ` +
        `check out refs/tags/${tag}`
    )
  }
}

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
}

function readTagAnnotation(tag) {
  try {
    return {
      type: git(['cat-file', '-t', `refs/tags/${tag}`]),
      subject: git(['for-each-ref', `refs/tags/${tag}`, '--format=%(contents:subject)'])
    }
  } catch {
    throw new Error(`release tag ${tag} does not exist in this checkout`)
  }
}

function main() {
  const tag = process.argv[2] ?? process.env.TAG
  try {
    const { version } = JSON.parse(readFileSync(PACKAGE_PATH, 'utf8'))
    assertReleaseTagMatchesPackage(tag, version)
    const annotation = readTagAnnotation(tag ?? '')
    assertKairoReleaseAnnotation(tag, annotation.type, annotation.subject)
    assertHeadMatchesTag(
      tag,
      git(['rev-parse', 'HEAD']),
      git(['rev-parse', `refs/tags/${tag}^{commit}`])
    )
    console.log(
      `[release-tag] ${tag} matches package.json version ${version}, is annotated and is HEAD`
    )
  } catch (error) {
    console.error(`[release-tag] ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main()
}
