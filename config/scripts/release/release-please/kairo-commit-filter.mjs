// release-please walks every commit reachable from main, including the commits an upstream sync
// merge brings in. Keep only commits that are the merge or squash commit of a Kairo pull request
// (plus Kairo release tag commits that may predate pull requests). Upstream commits have no
// associated pull request in this repository, so they cannot drive the changelog or version.
export function isKairoReleaseCommit(commit, kairoTagShas) {
  return (
    commit?.pullRequest?.mergeCommitOid === commit?.sha || kairoTagShas?.has?.(commit?.sha) === true
  )
}

function isMergeCommitMessage(message) {
  return /^Merge (?:pull request|branch|remote-tracking branch)\b/.test(message ?? '')
}

// A GitHub merge commit's subject is "Merge pull request ..." and the pull request title sits in
// the body. release-please splits only a fixed type list, so give it the title directly. That keeps
// one line per pull request and supports every type the title check allows, including `!`.
export function normalizeKairoReleaseCommit(commit, kairoTagShas) {
  if (!isKairoReleaseCommit(commit, kairoTagShas)) {
    return null
  }
  if (
    commit.pullRequest?.mergeCommitOid === commit.sha &&
    typeof commit.pullRequest.title === 'string' &&
    isMergeCommitMessage(commit.message)
  ) {
    return { ...commit, message: commit.pullRequest.title }
  }
  return commit
}

export function filterKairoReleaseCommits(commits, kairoTagShas) {
  return (commits ?? [])
    .map((commit) => normalizeKairoReleaseCommit(commit, kairoTagShas))
    .filter(Boolean)
}
