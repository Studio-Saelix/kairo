// release-please builds its branch from live main while its notes come from the event snapshot.
// These helpers fail a run whose branch base differs and render exactly one fresh snapshot marker.
import { releaseSnapshotMarker } from '../versioning/release-snapshot.mjs'

export async function assertReleaseBranchBase({ github, pullRequests, headSha }) {
  const octokit = github.getGitHubApi().octokit
  for (const pullRequest of pullRequests.filter(
    (candidate) => candidate?.number > 0 && candidate?.headBranchName
  )) {
    const ref = await octokit.git.getRef({
      owner: github.repository.owner,
      repo: github.repository.repo,
      ref: `heads/${pullRequest.headBranchName}`
    })
    const commit = await octokit.git.getCommit({
      owner: github.repository.owner,
      repo: github.repository.repo,
      commit_sha: ref.data.object.sha
    })
    const parent = commit.data.parents?.[0]?.sha
    if (parent !== headSha) {
      throw new Error(
        `release pull request #${pullRequest.number} branch was created from ${parent}, ` +
          `not the notes snapshot ${headSha}; rerun after main settles`
      )
    }
  }
}

export function withFreshReleaseBody(body, headSha, footer = '') {
  const withoutSnapshots = (body ?? '')
    .replace(/\n*<!--\s*kairo-release-snapshot:\s*[0-9a-f]{40}\s*-->\n*/g, '\n')
    .trimEnd()
  const withFooter =
    footer && !/^## Performance\s*$/m.test(withoutSnapshots)
      ? `${withoutSnapshots}\n\n${footer.trim()}`
      : withoutSnapshots
  return `${withFooter}\n\n${releaseSnapshotMarker(headSha)}\n`
}

export async function markReleaseSnapshot({ github, pullRequests, headSha, footer = '' }) {
  const octokit = github.getGitHubApi().octokit
  for (const pullRequest of pullRequests.filter(
    (candidate) => candidate?.number > 0 && candidate?.body
  )) {
    const body = withFreshReleaseBody(pullRequest.body, headSha, footer)
    await octokit.pulls.update({
      owner: github.repository.owner,
      repo: github.repository.repo,
      pull_number: pullRequest.number,
      body
    })
  }
}
