#!/usr/bin/env node
// release-please creates lightweight tags by default and the guard rejects those. The merged App
// release pull request is the approval. This finds the exact first-parent commit that introduced the
// manifest version, proves its App PR, its version change and its changelog, then tags that commit.
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  KAIRO_RELEASE_TAG_SUBJECT_PREFIX,
  assertReleaseTagMatchesPackage
} from './assert-release-tag.mjs'
import { isOnFirstParentLine } from './first-parent-history.mjs'
import { extractReleaseSnapshot } from './release-snapshot.mjs'
import { listKairoStableReleaseTags } from './kairo-release-tags.mjs'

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

function isAncestor(ancestor, descendant, cwd) {
  try {
    git(['merge-base', '--is-ancestor', ancestor, descendant], cwd)
    return true
  } catch {
    return false
  }
}

function versionParts(tag) {
  const match = /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag ?? '')
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
}

function compareVersions(left, right) {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) {
      return left[index] - right[index]
    }
  }
  return 0
}

export function previousKairoTag(tags, version) {
  const current = versionParts(`v${version}`)
  if (!current) {
    return null
  }
  return (
    (tags ?? [])
      .map((tag) => ({ tag, parts: versionParts(tag) }))
      .filter((entry) => entry.parts && compareVersions(entry.parts, current) < 0)
      .sort((left, right) => compareVersions(right.parts, left.parts))[0]?.tag ?? null
  )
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
      pullRequest.authorLogin === appAuthor
  )
}

// The commit list came from `commits/{sha}/pulls`, so association is the merge-method-independent
// proof. Merge, squash and rebase all associate the landed commit with the merged pull request.
export function authorizedReleasePullRequest(pullRequests, options) {
  return selectReleasePullRequests(pullRequests, options).find(
    (pullRequest) => typeof pullRequest.mergedAt === 'string'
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

function parentOf(sha, cwd) {
  return git(['rev-list', '--parents', '-n', '1', sha], cwd).trim().split(/\s+/)[1]
}

// The release commit is the first-parent commit that changed package.json and the manifest to this
// version. A later normal commit has the same version but no version change against its parent.
export function findReleaseCommit({ version, cwd, manifestPath = DEFAULT_MANIFEST_PATH }) {
  const tags = listKairoStableReleaseTags(cwd).filter((tag) => {
    try {
      const sha = git(['rev-parse', `refs/tags/${tag}^{commit}`], cwd).trim()
      return isOnFirstParentLine(sha, { cwd })
    } catch {
      return false
    }
  })
  const previous = previousKairoTag(tags, version)
  if (!previous) {
    throw new Error(`manifest version ${version} has no previous annotated Kairo tag`)
  }
  const previousSha = git(['rev-parse', `refs/tags/${previous}^{commit}`], cwd).trim()
  // Only commits that touch a version file can introduce the version. Capturing the whole
  // first-parent history exceeds the default subprocess buffer on current main.
  const commits = git(
    [
      'log',
      '--first-parent',
      '--reverse',
      '--format=%H',
      `${previousSha}..HEAD`,
      '--',
      'package.json',
      manifestPath
    ],
    cwd
  )
    .split('\n')
    .filter(Boolean)
  const candidates = commits.filter((sha) => {
    const at = versionAtCommit(sha, cwd, manifestPath)
    if (at?.packageVersion !== version || at?.manifestVersion !== version) {
      return false
    }
    const parent = parentOf(sha, cwd)
    const before = parent ? versionAtCommit(parent, cwd, manifestPath) : null
    return before?.packageVersion !== version || before?.manifestVersion !== version
  })
  if (candidates.length === 0) {
    throw new Error(
      `no first-parent commit introduced version ${version} after ${previous}; merge the release pull request first`
    )
  }
  if (candidates.length > 1) {
    throw new Error(`more than one first-parent commit introduced version ${version}`)
  }
  return { commit: candidates[0], previous, previousSha }
}

export function verifyReleaseCommit({
  releaseCommit,
  version,
  cwd,
  manifestPath = DEFAULT_MANIFEST_PATH,
  changelogPath = DEFAULT_CHANGELOG_PATH
}) {
  const parents = git(['rev-list', '--parents', '-n', '1', releaseCommit], cwd).trim().split(/\s+/)
  if (parents.length < 2) {
    throw new Error(`release commit ${releaseCommit} has no parent to compare`)
  }
  const [firstParent, secondParent] = parents.slice(1)
  const mergeCommit = parents.length >= 3
  // A merge commit must include current main. Squash and rebase land a single new commit, so their
  // freshness is the snapshot marker check in reconcileReleaseTag.
  if (mergeCommit && !isAncestor(firstParent, secondParent, cwd)) {
    throw new Error(
      `release pull request is behind main at ${firstParent}; rerun Release please to refresh it, then merge again`
    )
  }
  const atMerge = versionAtCommit(releaseCommit, cwd, manifestPath)
  const atParent = versionAtCommit(firstParent, cwd, manifestPath)
  if (atMerge?.packageVersion !== version || atMerge?.manifestVersion !== version) {
    throw new Error(`release commit ${releaseCommit} does not carry version ${version}`)
  }
  if (atParent?.packageVersion === version || atParent?.manifestVersion === version) {
    throw new Error(`release commit ${releaseCommit} did not introduce version ${version}`)
  }
  const changelog = gitShow(releaseCommit, changelogPath, cwd)
  if (!changelogMentionsVersion(changelog, version)) {
    throw new Error(`${changelogPath} at release commit ${releaseCommit} has no ${version} section`)
  }
  return { changelog, firstParent, secondParent, mergeCommit }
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
    if (existing.commit !== authorizedCommit) {
      throw new Error(
        `existing tag ${tag} points at ${existing.commit}, not the authorized release commit ` +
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
  if (!changelogMentionsVersion(changelog, version)) {
    throw new Error(
      `${DEFAULT_CHANGELOG_PATH} has no section for ${version}; refusing to tag an incomplete release`
    )
  }
  createTag(tag, `${KAIRO_RELEASE_TAG_SUBJECT_PREFIX} ${version}`, authorizedCommit)
  return { created: true, tag, commit: authorizedCommit, reason: 'release pull request merged' }
}

function listCommitPullRequests({ repo, sha }) {
  const output = execFileSync('gh', ['api', `repos/${repo}/commits/${sha}/pulls`], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
  return JSON.parse(output).map((pullRequest) => ({
    number: pullRequest.number,
    title: pullRequest.title,
    mergeCommitOid: pullRequest.merge_commit_sha,
    headBranchName: pullRequest.head?.ref,
    baseBranchName: pullRequest.base?.ref,
    headRepositoryFullName: pullRequest.head?.repo?.full_name,
    authorLogin: pullRequest.user?.login,
    mergedAt: pullRequest.merged_at,
    body: pullRequest.body ?? ''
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
  listPullRequests = listCommitPullRequests
}) {
  const version = JSON.parse(gitShow('HEAD', manifestPath, cwd))['.']
  if (!version) {
    throw new Error(`${manifestPath} at HEAD has no root package version`)
  }
  const headPackage = JSON.parse(gitShow('HEAD', 'package.json', cwd)).version
  if (headPackage !== version) {
    throw new Error(
      `package.json at HEAD is ${headPackage}, but ${manifestPath} says ${version}; refusing to tag`
    )
  }

  if (version === '0.1.0') {
    const existing = existingTag('v0.1.0', cwd)
    if (!existing) {
      throw new Error(
        'v0.1.0 is not tagged; tag the initial Kairo release with the manual flow before enabling automation'
      )
    }
    if (!isOnFirstParentLine(existing.commit, { cwd })) {
      throw new Error(`bootstrap tag v0.1.0 (${existing.commit}) is not on the first-parent line`)
    }
    return createKairoReleaseTag({
      version,
      authorizedCommit: existing.commit,
      changelog: '',
      cwd
    })
  }

  const { commit: releaseCommit } = findReleaseCommit({ version, cwd, manifestPath })
  const { changelog, firstParent } = verifyReleaseCommit({
    releaseCommit,
    version,
    cwd,
    manifestPath,
    changelogPath
  })
  const pullRequests = listPullRequests({ repo, sha: releaseCommit })
  const authorized = authorizedReleasePullRequest(pullRequests, {
    sha: releaseCommit,
    headRepository: repo,
    targetBranch,
    appAuthor
  })
  if (!authorized) {
    throw new Error(
      `release commit ${releaseCommit} is not a merged ${releaseBranchFor(targetBranch)} pull request ` +
        `by ${appAuthor} in ${repo}; refusing to tag`
    )
  }
  const snapshot = extractReleaseSnapshot(authorized.body)
  if (snapshot !== firstParent) {
    throw new Error(
      `release pull request notes snapshot ${snapshot ?? 'missing'} does not match merge base ` +
        `${firstParent}; rerun Release please and merge the refreshed pull request`
    )
  }
  return createKairoReleaseTag({
    version,
    authorizedCommit: releaseCommit,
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
