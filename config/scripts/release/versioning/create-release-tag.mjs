#!/usr/bin/env node
// release-please creates lightweight tags by default and the guard rejects those. The merged App
// release pull request is the approval. This finds that exact merge commit from the manifest version
// and tags it, even when another merge landed on main before checkout, and on a dispatch retry.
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
const DEFAULT_MANIFEST_PATH = 'config/release-please/.release-please-manifest.json'
const DEFAULT_CHANGELOG_PATH = 'docs/releases/CHANGELOG.md'

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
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

function gitShow(sha, path, cwd) {
  return git(['show', `${sha}:${path}`], cwd)
}

function isAncestor(sha, cwd) {
  try {
    git(['merge-base', '--is-ancestor', sha, 'HEAD'], cwd)
    return true
  } catch {
    return false
  }
}

export function releaseBranchFor(targetBranch) {
  return `release-please--branches--${targetBranch}`
}

export function selectReleasePullRequests(
  pullRequests,
  { headRepository, appAuthor, targetBranch }
) {
  const branch = releaseBranchFor(targetBranch)
  return (pullRequests ?? []).filter(
    (pullRequest) =>
      pullRequest.headBranchName === branch &&
      pullRequest.baseBranchName === targetBranch &&
      pullRequest.headRepositoryFullName === headRepository &&
      pullRequest.authorLogin === appAuthor &&
      typeof pullRequest.mergeCommitOid === 'string' &&
      pullRequest.mergeCommitOid.length > 0
  )
}

export function versionAtCommit(sha, cwd, manifestPath = DEFAULT_MANIFEST_PATH) {
  let packageVersion
  let manifestVersion
  try {
    packageVersion = JSON.parse(gitShow(sha, 'package.json', cwd)).version
    manifestVersion = JSON.parse(gitShow(sha, manifestPath, cwd))['.']
  } catch {
    return null
  }
  return { packageVersion, manifestVersion }
}

export function authorizedReleaseMerge(
  pullRequests,
  { version, cwd, manifestPath = DEFAULT_MANIFEST_PATH, ...identity }
) {
  const authorized = selectReleasePullRequests(pullRequests, identity).filter((pullRequest) => {
    if (!isAncestor(pullRequest.mergeCommitOid, cwd)) {
      return false
    }
    const atMerge = versionAtCommit(pullRequest.mergeCommitOid, cwd, manifestPath)
    return atMerge?.packageVersion === version && atMerge?.manifestVersion === version
  })
  const unique = new Map(authorized.map((pullRequest) => [pullRequest.mergeCommitOid, pullRequest]))
  if (unique.size > 1) {
    throw new Error(`more than one merged release pull request claims version ${version}`)
  }
  return unique.values().next().value ?? null
}

function existingTag(tag, cwd) {
  try {
    const type = git(['cat-file', '-t', `refs/tags/${tag}`], cwd).trim()
    const subject = git(
      ['for-each-ref', `refs/tags/${tag}`, '--format=%(contents:subject)'],
      cwd
    ).trim()
    const commit = git(['rev-parse', `refs/tags/${tag}^{commit}`], cwd).trim()
    return { type, subject, commit }
  } catch {
    return null
  }
}

export function createKairoReleaseTag({
  version,
  authorizedCommit,
  changelog,
  cwd = process.cwd(),
  createTag = (tag, subject, commit) => {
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
        subject,
        commit
      ],
      cwd
    )
    return { created: true, tag, commit }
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
    if (authorizedCommit && existing.commit !== authorizedCommit) {
      throw new Error(
        `existing tag ${tag} points at ${existing.commit}, not the merged release pull request ` +
          `${authorizedCommit}; refusing to move it`
      )
    }
    return { created: false, tag, commit: existing.commit, reason: 'already tagged' }
  }
  if (version === '0.1.0') {
    throw new Error(
      'v0.1.0 is not tagged; tag the initial Kairo release with the manual flow before enabling automation'
    )
  }
  if (!authorizedCommit) {
    throw new Error(
      `manifest version ${version} has no merged release pull request by the release App on main; ` +
        'merge the release pull request or rerun this workflow from main after it lands'
    )
  }
  if (!changelogMentionsVersion(changelog, version)) {
    throw new Error(
      `${DEFAULT_CHANGELOG_PATH} has no section for ${version}; refusing to tag an incomplete release`
    )
  }
  createTag(tag, `${KAIRO_RELEASE_TAG_SUBJECT_PREFIX} ${version}`, authorizedCommit)
  return { created: true, tag, commit: authorizedCommit, reason: 'release pull request merged' }
}

function listMergedPullRequests({ repo, targetBranch }) {
  const output = execFileSync(
    'gh',
    [
      'pr',
      'list',
      '--repo',
      repo,
      '--state',
      'merged',
      '--base',
      targetBranch,
      '--limit',
      '100',
      '--json',
      'number,title,mergeCommit,headRefName,baseRefName,headRepository,author,mergedAt'
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  )
  return JSON.parse(output).map((pullRequest) => ({
    number: pullRequest.number,
    title: pullRequest.title,
    mergeCommitOid: pullRequest.mergeCommit?.oid,
    headBranchName: pullRequest.headRefName,
    baseBranchName: pullRequest.baseRefName,
    headRepositoryFullName: pullRequest.headRepository?.nameWithOwner,
    authorLogin: pullRequest.author?.login,
    mergedAt: pullRequest.mergedAt
  }))
}

function parseArguments(argv) {
  const options = {
    targetBranch: 'main',
    manifestPath: DEFAULT_MANIFEST_PATH,
    changelogPath: DEFAULT_CHANGELOG_PATH,
    repo: process.env.GITHUB_REPOSITORY || 'Studio-Saelix/kairo'
  }
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    switch (argument) {
      case '--repo':
        options.repo = argv[++index]
        break
      case '--target-branch':
        options.targetBranch = argv[++index]
        break
      case '--app-author':
        options.appAuthor = argv[++index]
        break
      case '--manifest-file':
        options.manifestPath = argv[++index]
        break
      case '--changelog-path':
        options.changelogPath = argv[++index]
        break
      default:
        throw new Error(`unknown argument: ${argument}`)
    }
  }
  if (!options.repo.includes('/')) {
    throw new Error('--repo must be owner/repo')
  }
  if (!options.appAuthor) {
    throw new Error('--app-author is required')
  }
  return options
}

export function reconcileReleaseTag({
  repo,
  targetBranch,
  appAuthor,
  manifestPath,
  changelogPath,
  cwd = process.cwd(),
  listPullRequests = listMergedPullRequests
}) {
  const version = JSON.parse(gitShow('HEAD', manifestPath, cwd))['.']
  if (!version) {
    throw new Error(`${manifestPath} at HEAD has no root package version`)
  }
  const headVersion = JSON.parse(gitShow('HEAD', 'package.json', cwd)).version
  if (headVersion !== version) {
    throw new Error(
      `package.json at HEAD is ${headVersion}, but ${manifestPath} says ${version}; refusing to tag`
    )
  }
  const pullRequests = listPullRequests({ repo, targetBranch })
  const authorized = authorizedReleaseMerge(pullRequests, {
    version,
    cwd,
    manifestPath,
    headRepository: repo,
    targetBranch,
    appAuthor
  })
  let changelog = ''
  try {
    changelog = gitShow('HEAD', changelogPath, cwd)
  } catch {
    // The release PR creates it; a missing file fails the version check below.
  }
  return createKairoReleaseTag({
    version,
    authorizedCommit: authorized?.mergeCommitOid,
    changelog,
    cwd
  })
}

function writeOutput(result) {
  process.stdout.write(`created=${result.created}\n`)
  process.stdout.write(`tag=${result.tag}\n`)
  process.stdout.write(`commit=${result.commit ?? ''}\n`)
  process.stdout.write(`reason=${result.reason}\n`)
}

function main() {
  const options = parseArguments(process.argv.slice(2))
  const result = reconcileReleaseTag({ ...options, cwd: ROOT })
  writeOutput(result)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main()
  } catch (error) {
    console.error(`[release-tag] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
