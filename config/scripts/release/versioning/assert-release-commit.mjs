#!/usr/bin/env node
// Production signing accepts only a release tag whose commit is on the first-parent main line and,
// outside the v0.1.0 bootstrap, is the merged App release pull request. Membership uses bounded
// counts so current main does not overflow Node's subprocess buffer.
import { execFileSync } from 'node:child_process'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { isOnFirstParentLine } from './first-parent-history.mjs'

export const BOOTSTRAP_TAG = 'v0.1.0'
const RELEASE_BRANCH = 'release-please--branches--main'

export function isAuthorizedReleasePullRequest(
  pullRequests,
  { sha, appAuthor, targetBranch = 'main', headRepository }
) {
  return (pullRequests ?? []).some(
    (pullRequest) =>
      pullRequest.mergedAt &&
      pullRequest.mergeCommitOid === sha &&
      pullRequest.headBranchName === `release-please--branches--${targetBranch}` &&
      pullRequest.baseBranchName === targetBranch &&
      pullRequest.headRepositoryFullName === headRepository &&
      pullRequest.authorLogin === appAuthor
  )
}

export function assertAuthorizedReleaseCommit({
  sha,
  tag,
  onFirstParent,
  pullRequests = [],
  appAuthor,
  targetBranch = 'main',
  headRepository,
  bootstrapTag = BOOTSTRAP_TAG,
  firstParentOnly = false
}) {
  if (!onFirstParent) {
    throw new Error(`release commit ${sha} is not on the first-parent ${targetBranch} line`)
  }
  if (tag === bootstrapTag) {
    return { bootstrap: true }
  }
  if (firstParentOnly) {
    return { bootstrap: false, firstParentOnly: true }
  }
  if (
    !isAuthorizedReleasePullRequest(pullRequests, {
      sha,
      appAuthor,
      targetBranch,
      headRepository
    })
  ) {
    throw new Error(
      `release commit ${sha} is not the merged ${RELEASE_BRANCH} pull request by ${appAuthor}`
    )
  }
  return { bootstrap: false }
}

function commitPullRequests(repo, sha) {
  const output = execFileSync('gh', ['api', `repos/${repo}/commits/${sha}/pulls`, ], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
  return JSON.parse(output).map((pullRequest) => ({
    mergeCommitOid: pullRequest.merge_commit_sha,
    headBranchName: pullRequest.head?.ref,
    baseBranchName: pullRequest.base?.ref,
    headRepositoryFullName: pullRequest.head?.repo?.full_name,
    authorLogin: pullRequest.user?.login,
    mergedAt: pullRequest.merged_at
  }))
}

function main() {
  const sha = process.env.RELEASE_SHA
  const tag = process.env.TAG
  const repo = process.env.GITHUB_REPOSITORY || 'Studio-Saelix/kairo'
  const appAuthor = process.env.RELEASE_APP_AUTHOR
  const targetBranch = process.env.TARGET_BRANCH || 'main'
  const firstParentOnly = process.env.RELEASE_FIRST_PARENT_ONLY === '1'
  if (!sha || !tag) {
    throw new Error('RELEASE_SHA and TAG are required')
  }
  if (!appAuthor) {
    throw new Error('RELEASE_APP_AUTHOR is required')
  }
  const onFirstParent = isOnFirstParentLine(sha, {
    head: `refs/remotes/origin/${targetBranch}`
  })
  const pullRequests = tag === BOOTSTRAP_TAG || firstParentOnly ? [] : commitPullRequests(repo, sha)
  assertAuthorizedReleaseCommit({
    sha,
    tag,
    onFirstParent,
    pullRequests,
    appAuthor,
    targetBranch,
    headRepository: repo,
    firstParentOnly
  })
  console.log(`[release-commit] ${tag} ${sha} is an authorized ${targetBranch} release commit`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main()
  } catch (error) {
    console.error(`[release-commit] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
