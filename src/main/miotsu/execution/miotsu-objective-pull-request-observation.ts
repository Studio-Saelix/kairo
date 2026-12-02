import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'

export type PullRequestObservation = Readonly<{
  number: number
  url: string
  headSha: string
  baseBranch: string
  state: 'open' | 'merged' | 'closed' | 'draft' | 'unknown'
}>

export type PullRequestCandidate = Readonly<{
  number: number
  url: string
  headRefOid: string
  headRefName: string
  baseRefName: string
  state: string
  mergedAt: string | null
}>

export async function readPullRequest(
  repoPath: string,
  repository: string,
  branch: string,
  baseBranch: string,
  implementationHeadSha: string,
  attemptStartedAt: string
): Promise<PullRequestObservation> {
  const { stdout } = await ghExecFileAsync(
    [
      'pr',
      'list',
      '--repo',
      repository,
      '--head',
      branch,
      '--state',
      'all',
      '--limit',
      '50',
      '--json',
      'number,url,headRefOid,headRefName,baseRefName,state,isDraft,mergedAt'
    ],
    { cwd: repoPath, idempotent: true }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the JSON shape is validated field by field below.
  const rows = JSON.parse(stdout) as unknown
  if (!Array.isArray(rows)) {
    throw new Error('invalid pull request list response')
  }
  const candidates = rows.filter(isPullRequestCandidate)
  const selected = selectAttemptPullRequest(candidates, {
    branch,
    baseBranch,
    implementationHeadSha,
    attemptStartedAt
  })
  return selected === null
    ? { number: 0, url: '', headSha: '', baseBranch: '', state: 'unknown' }
    : {
        number: selected.number,
        url: selected.url,
        headSha: selected.headRefOid,
        baseBranch: selected.baseRefName,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: gh reports one of these pull request states.
        state: pullRequestState(selected.state)
      }
}

/**
 * Only the pull request this attempt created is evidence: its head is the observed implementation
 * commit, its branch is the claimed one and it was not merged before the attempt started. A merged
 * pull request from an earlier objective on the same branch is therefore ignored. REQ-238.
 */
export function selectAttemptPullRequest(
  candidates: readonly PullRequestCandidate[],
  input: Readonly<{
    branch: string
    baseBranch: string
    implementationHeadSha: string
    attemptStartedAt: string
  }>
): PullRequestCandidate | null {
  const started = Date.parse(input.attemptStartedAt)
  const matching = candidates.filter((candidate) => {
    if (
      candidate.headRefOid !== input.implementationHeadSha ||
      candidate.headRefName !== input.branch ||
      candidate.baseRefName !== input.baseBranch
    ) {
      return false
    }
    // A merged pull request belongs to an earlier attempt unless it merged after this attempt began.
    return !(
      candidate.state.toUpperCase() === 'MERGED' &&
      candidate.mergedAt !== null &&
      Number.isFinite(started) &&
      Date.parse(candidate.mergedAt) < started
    )
  })
  return (
    matching.find((candidate) => candidate.state.toUpperCase() === 'OPEN') ?? matching[0] ?? null
  )
}

function isPullRequestCandidate(row: unknown): row is PullRequestCandidate {
  if (typeof row !== 'object' || row === null) {
    return false
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every field is checked next.
  const value = row as Record<string, unknown>
  return (
    typeof value.number === 'number' &&
    typeof value.url === 'string' &&
    typeof value.headRefOid === 'string' &&
    typeof value.headRefName === 'string' &&
    typeof value.baseRefName === 'string' &&
    typeof value.state === 'string' &&
    (value.mergedAt === null || typeof value.mergedAt === 'string')
  )
}

function pullRequestState(state: string): PullRequestObservation['state'] {
  switch (state.toUpperCase()) {
    case 'OPEN':
      return 'open'
    case 'MERGED':
      return 'merged'
    case 'CLOSED':
      return 'closed'
    case 'DRAFT':
      return 'draft'
    default:
      return 'unknown'
  }
}
