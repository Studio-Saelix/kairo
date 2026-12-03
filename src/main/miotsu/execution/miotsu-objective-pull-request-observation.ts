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
  createdAt: string
  mergedAt: string | null
}>

/** Reads the pull request already open for the branch; it predates any attempt starting now. */
export async function readOpenPullRequest(
  repoPath: string,
  repository: string,
  branch: string
): Promise<{ number: number; url: string } | null> {
  const { stdout } = await ghExecFileAsync(
    [
      'pr',
      'list',
      '--repo',
      repository,
      '--head',
      branch,
      '--state',
      'open',
      '--limit',
      '1',
      '--json',
      'number,url'
    ],
    { cwd: repoPath, idempotent: true }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the JSON shape is validated field by field below.
  const rows = JSON.parse(stdout) as unknown
  if (!Array.isArray(rows)) {
    throw new Error('invalid open pull request list response')
  }
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) {
      continue
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every field is checked next.
    const value = row as Record<string, unknown>
    if (typeof value.number === 'number' && typeof value.url === 'string') {
      return { number: value.number, url: value.url }
    }
  }
  return null
}

export async function readPullRequest(
  repoPath: string,
  repository: string,
  branch: string,
  baseBranch: string,
  attemptStartedAt: string,
  implementationHeadSha?: string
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
      'number,url,headRefOid,headRefName,baseRefName,state,isDraft,createdAt,mergedAt'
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
    ...(implementationHeadSha === undefined ? {} : { implementationHeadSha }),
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
    /** When a head was already observed it must match; the probe takes this head from the PR. */
    implementationHeadSha?: string
    attemptStartedAt: string
  }>
): PullRequestCandidate | null {
  const started = parseAttemptStartedAtUtc(input.attemptStartedAt)
  const matching = candidates.filter((candidate) => {
    if (
      (input.implementationHeadSha !== undefined &&
        candidate.headRefOid !== input.implementationHeadSha) ||
      candidate.headRefName !== input.branch ||
      candidate.baseRefName !== input.baseBranch
    ) {
      return false
    }
    const created = Date.parse(candidate.createdAt)
    if (!Number.isFinite(started) || !Number.isFinite(created) || created < started) {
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

/**
 * `dispatch_contexts.dispatched_at` is SQLite's naive UTC (`YYYY-MM-DD HH:MM:SS`). Parsing it
 * directly makes Node read it as local time, so east of UTC an old merged pull request would fall
 * inside the new attempt. A time without an offset is always UTC here.
 */
export function parseAttemptStartedAtUtc(value: string): number {
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    return Number.NaN
  }
  const hasTime = /[T ]/.test(trimmed)
  const hasOffset = /(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(trimmed)
  return Date.parse(hasTime && !hasOffset ? `${trimmed.replace(' ', 'T')}Z` : trimmed)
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
    typeof value.createdAt === 'string' &&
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
