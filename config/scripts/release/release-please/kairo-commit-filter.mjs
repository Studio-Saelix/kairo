// release-please walks every commit reachable from main. An upstream sync merge adds hundreds of
// upstream commits through its second parent, so the Kairo release range is the first-parent line
// only, bounded by the latest annotated Kairo tag. This keeps sync history out deterministically.
import { execFileSync } from 'node:child_process'
import { isOnFirstParentLine } from '../versioning/first-parent-history.mjs'
import { isReleaseBranchFor, releaseBranchFor } from './release-pr-identity.mjs'
import { listKairoStableReleaseTags } from '../versioning/kairo-release-tags.mjs'

const MERGE_PULL_REQUEST = /^Merge pull request #(\d+) from /
const SQUASH_PULL_REQUEST = /\(#(\d+)\)\s*$/
const COMMIT_OVERRIDE =
  /<!--\s*BEGIN_COMMIT_OVERRIDE\s*-->([\s\S]*?)<!--\s*END_COMMIT_OVERRIDE\s*-->/

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

export { isOnFirstParentLine }

export function parsePullRequestNumber(message) {
  const text = (message ?? '').trim()
  const merge = MERGE_PULL_REQUEST.exec(text)
  if (merge) {
    return Number(merge[1])
  }
  const squash = SQUASH_PULL_REQUEST.exec(text.split('\n')[0] ?? '')
  return squash ? Number(squash[1]) : null
}

export function extractCommitOverride(body) {
  const match = COMMIT_OVERRIDE.exec(body ?? '')
  const override = match?.[1]?.trim()
  return override ? override : null
}

export { isReleaseBranchFor, releaseBranchFor }

// The open release pull request must be this repository's exact App branch. A fork branch with the
// same name must never be selected for a release-please update.
export function isReleaseAppPullRequest(
  pullRequest,
  { headRepositoryFullName, targetBranch, appAuthor }
) {
  return (
    isReleaseBranchFor(pullRequest?.headBranchName, targetBranch) &&
    pullRequest?.baseBranchName === targetBranch &&
    pullRequest?.headRepositoryFullName === headRepositoryFullName &&
    pullRequest?.authorLogin === appAuthor
  )
}

export function isVerifiedPullRequest(pullRequest, { owner, repo, targetBranch }) {
  return (
    pullRequest?.baseBranchName === targetBranch &&
    pullRequest?.headRepositoryFullName === `${owner}/${repo}`
  )
}

// Keep the pull request title as the subject and retain the commit body, including BREAKING CHANGE
// footers. Replacing the whole message with the title silently dropped them.
export function replaceMergeSubject(message, title) {
  const lines = (message ?? '').replace(/\r\n/g, '\n').split('\n')
  let index = 1
  while (index < lines.length && lines[index].trim() === '') {
    index += 1
  }
  if (lines[index]?.trim() === (title ?? '').trim()) {
    index += 1
  }
  const body = lines.slice(index).join('\n').trim()
  return body ? `${title}\n\n${body}` : title
}

export function normalizeKairoReleaseCommit(commit, context) {
  const pullRequest = commit?.pullRequest
  if (!pullRequest) {
    return commit
  }
  if (!isVerifiedPullRequest(pullRequest, context) || pullRequest.mergeCommitOid !== commit.sha) {
    return { ...commit, pullRequest: undefined }
  }
  // Apply the override here and clear the body, so release-please's own preprocessor cannot read a
  // different section from an association this runner did not trust.
  const trusted = { ...pullRequest, body: '' }
  const override = extractCommitOverride(pullRequest.body)
  if (override) {
    return { ...commit, message: override, pullRequest: trusted }
  }
  if (/^Merge (?:pull request|branch|remote-tracking branch)\b/.test(commit.message ?? '')) {
    return {
      ...commit,
      message: replaceMergeSubject(commit.message, pullRequest.title),
      pullRequest: trusted
    }
  }
  return { ...commit, pullRequest: trusted }
}

export function releaseBoundaryForManifest({ manifestPath, cwd = process.cwd() }) {
  let version
  try {
    version = JSON.parse(git(['show', `HEAD:${manifestPath}`], cwd))['.']
  } catch {
    throw new Error(`${manifestPath} cannot be read at HEAD`)
  }
  if (!version) {
    throw new Error(`${manifestPath} has no root package version at HEAD`)
  }
  const tag = `v${version}`
  if (!listKairoStableReleaseTags(cwd).includes(tag)) {
    throw new Error(
      `manifest version ${version} has no annotated Kairo tag ${tag}; tag the release before running release-please`
    )
  }
  const sha = git(['rev-parse', `refs/tags/${tag}^{commit}`], cwd).trim()
  if (!isOnFirstParentLine(sha, { cwd })) {
    throw new Error(`Kairo release tag ${tag} (${sha}) is not on the first-parent line of HEAD`)
  }
  const packageVersion = JSON.parse(git(['show', `${sha}:package.json`], cwd)).version
  let manifestVersion = null
  try {
    manifestVersion = JSON.parse(git(['show', `${sha}:${manifestPath}`], cwd))['.']
  } catch {
    // The manual v0.1.0 bootstrap predates the release-please manifest. Only that tag may omit it.
    if (version !== '0.1.0') {
      throw new Error(`Kairo release tag ${tag} has no ${manifestPath}`)
    }
  }
  if (packageVersion !== version || (manifestVersion !== null && manifestVersion !== version)) {
    throw new Error(
      `Kairo release tag ${tag} does not name package.json ${packageVersion} and manifest ${manifestVersion}`
    )
  }
  return { tag, sha, version }
}

// release-please's CommitSplit throws when a commit has no file list. The GraphQL iterator backfills
// this; the local first-parent iterator must provide the same shape or the release job dies before
// it can open a pull request.
function changedFiles(sha, cwd) {
  let output
  try {
    output = git(['diff-tree', '--no-commit-id', '--name-only', '-r', `${sha}^1`, sha], cwd)
  } catch {
    output = git(['diff-tree', '--no-commit-id', '--name-only', '-r', '--root', sha], cwd)
  }
  return output.split('\n').filter(Boolean)
}

// Newest first, exactly the order release-please expects. The range is bounded by the previous
// annotated Kairo tag, so no fixed search depth can silently truncate it.
export function readFirstParentCommits(cwd, boundary) {
  if (!boundary?.sha) {
    throw new Error('a peeled Kairo release boundary is required')
  }
  const recordSeparator = '\u001e'
  const fieldSeparator = '\u001f'
  const output = git(
    [
      'log',
      '--first-parent',
      `--format=%H${fieldSeparator}%an${fieldSeparator}%ae${fieldSeparator}%B${recordSeparator}`,
      `${boundary.sha}..HEAD`
    ],
    cwd
  )
  return output
    .split(recordSeparator)
    .map((record) => record.replace(/^\n/, ''))
    .filter(Boolean)
    .map((record) => {
      const [sha, name, email, message] = record.split(fieldSeparator)
      return {
        sha,
        message: (message ?? '').replace(/\n+$/, ''),
        author: { name, email },
        files: changedFiles(sha, cwd)
      }
    })
}

export function filterKairoReleaseCommits(commits, context) {
  return (commits ?? [])
    .map((commit) => normalizeKairoReleaseCommit(commit, context))
    .filter(Boolean)
}
