// release-please walks every commit reachable from main. An upstream sync merge adds hundreds of
// upstream commits through its second parent, so the Kairo release range is the first-parent line
// only, bounded by the latest annotated Kairo tag. This keeps sync history out deterministically.
import { execFileSync } from 'node:child_process'
import { listKairoStableReleaseTags } from '../versioning/kairo-release-tags.mjs'

const MERGE_PULL_REQUEST = /^Merge pull request #(\d+) from /
const SQUASH_PULL_REQUEST = /\(#(\d+)\)\s*$/
const COMMIT_OVERRIDE =
  /<!--\s*BEGIN_COMMIT_OVERRIDE\s*-->([\s\S]*?)<!--\s*END_COMMIT_OVERRIDE\s*-->/

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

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

export function releaseBranchFor(targetBranch) {
  return `release-please--branches--${targetBranch}`
}

// The open release pull request must be this repository's exact App branch. A fork branch with the
// same name must never be selected for a release-please update.
export function isReleaseAppPullRequest(
  pullRequest,
  { headRepositoryFullName, targetBranch, appAuthor }
) {
  return (
    pullRequest?.headBranchName === releaseBranchFor(targetBranch) &&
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
  if (!pullRequest || !isVerifiedPullRequest(pullRequest, context)) {
    return commit
  }
  const override = extractCommitOverride(pullRequest.body)
  if (override) {
    return { ...commit, message: override }
  }
  if (pullRequest.mergeCommitOid !== commit.sha) {
    return commit
  }
  if (/^Merge (?:pull request|branch|remote-tracking branch)\b/.test(commit.message ?? '')) {
    return { ...commit, message: replaceMergeSubject(commit.message, pullRequest.title) }
  }
  return commit
}

export function selectLatestKairoTag(tags) {
  const versions = (tags ?? [])
    .map((tag) => /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag))
    .filter(Boolean)
    .map((match) => ({
      tag: match[0],
      parts: [Number(match[1]), Number(match[2]), Number(match[3])]
    }))
  versions.sort((left, right) => {
    for (let index = 0; index < 3; index += 1) {
      if (left.parts[index] !== right.parts[index]) {
        return right.parts[index] - left.parts[index]
      }
    }
    return 0
  })
  return versions[0]?.tag ?? null
}

export function latestKairoReleaseBoundary(cwd = process.cwd()) {
  const tag = selectLatestKairoTag(listKairoStableReleaseTags(cwd))
  if (!tag) {
    throw new Error(
      'no annotated Kairo release tag exists; tag the initial release before running release-please'
    )
  }
  let sha
  try {
    sha = git(['rev-parse', `refs/tags/${tag}^{commit}`], cwd).trim()
  } catch {
    throw new Error(`Kairo release tag ${tag} cannot be peeled to a commit in this checkout`)
  }
  try {
    git(['merge-base', '--is-ancestor', sha, 'HEAD'], cwd)
  } catch {
    throw new Error(`Kairo release tag ${tag} (${sha}) is not an ancestor of HEAD`)
  }
  return { tag, sha }
}

// Newest first, exactly the order release-please expects. The range is bounded by the previous
// annotated Kairo tag, so no fixed search depth can silently truncate it.
export function readFirstParentCommits(
  cwd = process.cwd(),
  boundary = latestKairoReleaseBoundary(cwd)
) {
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
        author: { name, email }
      }
    })
}

export function filterKairoReleaseCommits(commits, context) {
  return (commits ?? [])
    .map((commit) => normalizeKairoReleaseCommit(commit, context))
    .filter(Boolean)
}
