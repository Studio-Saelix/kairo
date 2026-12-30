import { createHash } from 'node:crypto'
import { CONNECTOR_LIMITS } from '@orca-cloud/connector-contract'
import { z } from 'zod'

// GitHub App payloads, reduced to the fields the ingest reads. Unknown fields are dropped by the
// schema, so nothing payload-shaped reaches storage or logs.

const RepositorySchema = z.object({
  id: z.number().int().positive(),
  full_name: z.string().min(1).max(300),
  html_url: z.string().optional()
})

const SenderSchema = z.object({
  id: z.number().int().positive(),
  login: z.string().min(1).max(100)
})

const PullRequestSchema = z.object({
  id: z.number().int().positive(),
  number: z.number().int().positive(),
  title: z.string().optional(),
  html_url: z.string().optional(),
  merged: z.boolean().nullish(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
  closed_at: z.string().nullish(),
  merged_at: z.string().nullish(),
  head: z
    .object({
      ref: z.string().min(1).max(256),
      sha: z.string().min(1).max(64),
      repo: z.object({ id: z.number().int().positive() }).nullish()
    })
    .nullish()
})

const ReviewSchema = z.object({
  id: z.number().int().positive(),
  state: z.string().min(1).max(64),
  body: z.string().nullish(),
  html_url: z.string().optional(),
  submitted_at: z.string().optional()
})

const CommentSchema = z.object({
  id: z.number().int().positive(),
  body: z.string().nullish(),
  html_url: z.string().optional(),
  created_at: z.string().optional()
})

const IssueSchema = z.object({
  id: z.number().int().positive(),
  number: z.number().int().positive(),
  title: z.string().optional(),
  html_url: z.string().optional()
})

const CheckRunSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().min(1).max(200),
  head_sha: z.string().min(1).max(64),
  status: z.string().optional(),
  conclusion: z.string().nullish(),
  html_url: z.string().optional(),
  completed_at: z.string().optional(),
  pull_requests: z.array(z.object({ number: z.number().int().positive() })).optional()
})

const CheckSuiteSchema = z.object({
  id: z.number().int().positive(),
  head_sha: z.string().min(1).max(64),
  head_branch: z.string().nullish(),
  status: z.string().optional(),
  conclusion: z.string().nullish(),
  app: z.object({ name: z.string().min(1).max(200) }).nullish(),
  html_url: z.string().optional(),
  updated_at: z.string().optional(),
  pull_requests: z.array(z.object({ number: z.number().int().positive() })).optional()
})

const EnvelopeSchema = z.object({
  action: z.string().min(1).max(64).optional(),
  installation: z.object({ id: z.number().int().positive() }).optional(),
  repository: RepositorySchema.optional(),
  sender: SenderSchema.optional(),
  pull_request: PullRequestSchema.optional(),
  review: ReviewSchema.optional(),
  comment: CommentSchema.optional(),
  issue: IssueSchema.optional(),
  label: z.object({ name: z.string().min(1).max(200) }).optional(),
  check_run: CheckRunSchema.optional(),
  check_suite: CheckSuiteSchema.optional()
})

export const InstallationLifecycleSchema = z.object({
  action: z.string().min(1).max(64),
  installation: z.object({
    id: z.number().int().positive(),
    account: z
      .object({ login: z.string().min(1).max(100), type: z.string().min(1).max(32) })
      .optional(),
    repository_selection: z.enum(['all', 'selected']).optional(),
    // Signed state: a later suspend/unsuspend carries a newer updated_at, so the key differs.
    suspended_at: z.string().nullish(),
    updated_at: z.string().optional()
  }),
  repositories: z
    .array(z.object({ id: z.number().int().positive(), full_name: z.string().min(1) }))
    .optional(),
  repositories_added: z
    .array(z.object({ id: z.number().int().positive(), full_name: z.string().min(1) }))
    .optional(),
  repositories_removed: z
    .array(z.object({ id: z.number().int().positive(), full_name: z.string().min(1) }))
    .optional(),
  repository_selection: z.enum(['all', 'selected']).optional()
})

export type InstallationLifecyclePayload = z.infer<typeof InstallationLifecycleSchema>

export type GitHubPullRequestRef = Readonly<{
  repoId: string
  number: number
  headRef: string
  headSha: string
  headRepoId?: string
}>

export type NormalizedGitHubEvent = Readonly<{
  // GitHub's own delivery name and action, kept for the audit line.
  githubEvent: string
  action: string
  source: 'github'
  event: string
  contentKey: string
  installationId: string
  repoId: string
  actorId: string
  occurredAt: number
  in: string
  inRef: string
  subject: string
  subjectRef: string
  actor: string
  place: string
  url?: string
  text?: string
  label?: string
  pr?: GitHubPullRequestRef
}>

export type NormalizeResult =
  | { kind: 'event'; event: NormalizedGitHubEvent }
  | { kind: 'unsupported'; reason: string }

const MAX_TEXT = CONNECTOR_LIMITS.maxTriggerTextLength
const MAX_DISPLAY = CONNECTOR_LIMITS.maxDisplayTextLength
// oxlint-disable-next-line no-control-regex -- control characters are exactly what this content check rejects.
const CONTROL_AND_BIDI = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/
const GITHUB_URL = 'https://github.com/'

// Event text is attacker-controlled: one line, no control or bidi characters, capped by the contract.
function clean(value: string, max: number): string {
  return value.replace(CONTROL_AND_BIDI, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

function safeUrl(value: string | undefined): string | undefined {
  if (value === undefined || value.length > 2048 || !value.startsWith(GITHUB_URL)) {
    return undefined
  }
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.hostname === 'github.com' ? value : undefined
  } catch {
    return undefined
  }
}

function occurredAt(value: string | undefined, fallback: number): number {
  if (value === undefined) {
    return fallback
  }
  const parsed = Date.parse(value)
  // A payload clock ahead of receipt must not make the event look newer than it is.
  return Number.isFinite(parsed) && parsed >= 0 ? Math.min(Math.trunc(parsed), fallback) : fallback
}

const stateDigest = (parts: readonly (string | number)[]): string =>
  createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 32)

// Lifecycle events get the same signed-content treatment as delivery events: the action plus a
// digest of the state the payload asserts, including the signed instant. A captured body replayed
// under a fresh GUID collapses, while a later genuine suspend/unsuspend (or repo removal) differs.
export function installationContentKey(
  event: 'installation' | 'installation_repositories',
  payload: InstallationLifecyclePayload
): string {
  const id = String(payload.installation.id)
  // GitHub always sends updated_at; older fakes may not, so fall back to the action alone there.
  const signedState = stateDigest([
    payload.installation.suspended_at ?? '',
    payload.installation.updated_at ?? ''
  ])
  const hasSignedState =
    payload.installation.suspended_at !== undefined || payload.installation.updated_at !== undefined
  if (event === 'installation') {
    if (payload.action === 'created' || payload.action === 'deleted') {
      return `installation.${id}:${payload.action}:${stateDigest([
        payload.installation.account?.login ?? '',
        payload.installation.account?.type ?? '',
        payload.installation.repository_selection ?? '',
        payload.installation.updated_at ?? '',
        ...(payload.repositories ?? []).map((repo) => repo.id)
      ])}`
    }
    return hasSignedState
      ? `installation.${id}:${payload.action}:${signedState}`
      : `installation.${id}:${payload.action}`
  }
  const repositories =
    payload.action === 'added' ? payload.repositories_added : payload.repositories_removed
  return `installation.${id}:repositories.${payload.action}:${stateDigest([
    payload.repository_selection ?? payload.installation.repository_selection ?? '',
    payload.installation.updated_at ?? '',
    ...(repositories ?? []).map((repo) => repo.id)
  ])}`
}

function pullRequestRef(
  pullRequest: z.infer<typeof PullRequestSchema> | undefined,
  repoId: string
): GitHubPullRequestRef | undefined {
  const head = pullRequest?.head
  if (pullRequest === undefined || head === undefined || head === null) {
    return undefined
  }
  const headSha = head.sha.toLowerCase()
  if (!SHA.test(headSha)) {
    return undefined
  }
  return {
    repoId,
    number: pullRequest.number,
    headRef: clean(head.ref, 256),
    headSha,
    ...(head.repo ? { headRepoId: String(head.repo.id) } : {})
  }
}

// The third key component identifies the signed content: the head sha for a pull request, the
// review or comment id for a review event, so two reviews of one commit never fold.
function pullRequestMapping(action: string): string | null {
  switch (action) {
    case 'opened':
    case 'reopened':
      return 'pr_opened'
    case 'synchronize':
      return 'pr_pushed'
    case 'ready_for_review':
      return 'pr_ready'
    case 'labeled':
      return 'labeled'
    case 'closed':
      return null
    default:
      return null
  }
}

export function normalizeGitHubEvent(
  githubEvent: string,
  rawPayload: unknown,
  now: number
): NormalizeResult {
  const parsed = EnvelopeSchema.safeParse(rawPayload)
  if (!parsed.success) {
    return { kind: 'unsupported', reason: 'shape' }
  }
  const payload = parsed.data
  const installation = payload.installation
  const repository = payload.repository
  const sender = payload.sender
  if (installation === undefined || repository === undefined || sender === undefined) {
    return { kind: 'unsupported', reason: 'shape' }
  }
  const action = payload.action
  if (action === undefined) {
    return { kind: 'unsupported', reason: 'action' }
  }

  const installationId = String(installation.id)
  const repoId = String(repository.id)
  const fullName = clean(repository.full_name, MAX_DISPLAY)
  const inRef = `github:${installationId}:${repoId}`
  const actorId = String(sender.id)
  const actor = clean(sender.login, MAX_DISPLAY)
  const base = {
    githubEvent,
    action,
    source: 'github' as const,
    installationId,
    repoId,
    actorId,
    in: fullName,
    inRef,
    actor,
    place: fullName
  }

  if (githubEvent === 'pull_request') {
    const pullRequest = payload.pull_request
    if (pullRequest === undefined) {
      return { kind: 'unsupported', reason: 'shape' }
    }
    const kind =
      action === 'closed'
        ? pullRequest.merged === true
          ? 'pr_merged'
          : 'pr_closed'
        : pullRequestMapping(action)
    if (kind === null) {
      return { kind: 'unsupported', reason: 'action' }
    }
    const sha = pullRequest.head?.sha.toLowerCase()
    if (sha === undefined || !SHA.test(sha)) {
      return { kind: 'unsupported', reason: 'shape' }
    }
    const subject = `${fullName}#${pullRequest.number}`
    const pr = pullRequestRef(pullRequest, repoId)
    const label = payload.label ? clean(payload.label.name, MAX_DISPLAY) : undefined
    // A label is part of the signed content: two labels on one head sha are two events.
    const contentKey =
      action === 'labeled' && label !== undefined
        ? `${pullRequest.id}:labeled:${label}:${sha}`
        : `${pullRequest.id}:${action}:${sha}`
    // Opened/closed carry their own instant; updated_at is the object's latest modification.
    const instant =
      action === 'opened' || action === 'reopened'
        ? (pullRequest.created_at ?? pullRequest.updated_at)
        : action === 'closed'
          ? (pullRequest.closed_at ?? pullRequest.merged_at ?? pullRequest.updated_at)
          : pullRequest.updated_at
    return {
      kind: 'event',
      event: {
        ...base,
        event: kind,
        contentKey,
        occurredAt: occurredAt(instant, now),
        subject,
        subjectRef: `${inRef}:${pullRequest.number}`,
        url: safeUrl(pullRequest.html_url),
        text: clean(pullRequest.title ?? '', MAX_TEXT),
        ...(label === undefined ? {} : { label }),
        ...(pr === undefined ? {} : { pr })
      }
    }
  }

  if (githubEvent === 'pull_request_review') {
    const review = payload.review
    const pullRequest = payload.pull_request
    if (action !== 'submitted' || review === undefined || pullRequest === undefined) {
      return { kind: 'unsupported', reason: 'action' }
    }
    const subject = `${fullName}#${pullRequest.number}`
    const pr = pullRequestRef(pullRequest, repoId)
    return {
      kind: 'event',
      event: {
        ...base,
        event: 'review',
        contentKey: `${pullRequest.id}:${action}:${review.id}`,
        occurredAt: occurredAt(review.submitted_at, now),
        subject,
        subjectRef: `${inRef}:${pullRequest.number}`,
        url: safeUrl(review.html_url),
        text: clean(`${review.state}${review.body ? `: ${review.body}` : ''}`, MAX_TEXT),
        ...(pr === undefined ? {} : { pr })
      }
    }
  }

  if (githubEvent === 'pull_request_review_comment') {
    const comment = payload.comment
    const pullRequest = payload.pull_request
    if (action !== 'created' || comment === undefined || pullRequest === undefined) {
      return { kind: 'unsupported', reason: 'action' }
    }
    const subject = `${fullName}#${pullRequest.number}`
    const pr = pullRequestRef(pullRequest, repoId)
    return {
      kind: 'event',
      event: {
        ...base,
        event: 'review_comment',
        contentKey: `${pullRequest.id}:${action}:${comment.id}`,
        occurredAt: occurredAt(comment.created_at, now),
        subject,
        subjectRef: `${inRef}:${pullRequest.number}`,
        url: safeUrl(comment.html_url),
        text: clean(comment.body ?? '', MAX_TEXT),
        ...(pr === undefined ? {} : { pr })
      }
    }
  }

  if (githubEvent === 'issue_comment') {
    const issue = payload.issue
    const comment = payload.comment
    if (action !== 'created' || issue === undefined || comment === undefined) {
      return { kind: 'unsupported', reason: 'action' }
    }
    const subject = `${fullName}#${issue.number}`
    return {
      kind: 'event',
      event: {
        ...base,
        event: 'comment',
        contentKey: `${issue.id}:${action}:${comment.id}`,
        occurredAt: occurredAt(comment.created_at, now),
        subject,
        subjectRef: `${inRef}:${issue.number}`,
        url: safeUrl(comment.html_url ?? issue.html_url),
        text: clean(comment.body ?? '', MAX_TEXT)
      }
    }
  }

  if (githubEvent === 'check_run' || githubEvent === 'check_suite') {
    if (action !== 'completed') {
      return { kind: 'unsupported', reason: 'action' }
    }
    const checkRun = githubEvent === 'check_run' ? payload.check_run : undefined
    const checkSuite = githubEvent === 'check_suite' ? payload.check_suite : undefined
    const check = checkRun ?? checkSuite
    if (check === undefined) {
      return { kind: 'unsupported', reason: 'shape' }
    }
    if (check.conclusion !== 'failure' && check.conclusion !== 'timed_out') {
      return { kind: 'unsupported', reason: 'conclusion' }
    }
    const sha = check.head_sha.toLowerCase()
    if (!SHA.test(sha)) {
      return { kind: 'unsupported', reason: 'shape' }
    }
    const name =
      checkRun !== undefined
        ? checkRun.name
        : (checkSuite?.app?.name ?? checkSuite?.head_branch ?? 'check suite')
    // A check that names a pull request belongs to that PR's conversation; only a PR-less check
    // falls back to the head sha.
    const pullRequestNumber = check.pull_requests?.[0]?.number
    const subject =
      pullRequestNumber === undefined ? `${fullName}@${sha}` : `${fullName}#${pullRequestNumber}`
    return {
      kind: 'event',
      event: {
        ...base,
        event: 'ci_failed',
        // One key per failing head sha: check_run and check_suite fold into one run.
        contentKey: `${repoId}:${action}:${sha}`,
        occurredAt: occurredAt(
          checkRun !== undefined ? checkRun.completed_at : checkSuite?.updated_at,
          now
        ),
        subject,
        subjectRef: `${inRef}:${pullRequestNumber ?? sha}`,
        url: safeUrl(check.html_url ?? repository.html_url),
        text: clean(name, MAX_TEXT)
      }
    }
  }

  return { kind: 'unsupported', reason: 'event' }
}
