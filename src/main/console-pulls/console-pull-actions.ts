// Pull requests from Kairo Cloud's console (ADR-0014), through this computer's own GitHub sign-in.
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import {
  resolveGitHubPRMergeState,
  type GitHubPRMergeStateKind
} from '#shared/github/pull-requests/merge/pull-request-merge-state'
import { parseGitHubIssueOrPRLink, type RepoSlug } from '#shared/github/repositories/links'
import { splitWorktreeId } from '#shared/worktree/id'
import type { Repo } from '#shared/repository/repo-types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  CONSOLE_MERGE_WAYS,
  CONSOLE_PULL_LIMITS,
  type CONSOLE_MERGE_STOPS,
  type ConsoleMergeWay,
  type ConsolePull
} from '../../../cloud/packages/connector-contract/src/console-pull-messages'
import type { ConsoleAction } from '../../../cloud/packages/connector-contract/src/console-action-messages'
import { WORK_PR_REVIEWS } from '../../../cloud/packages/connector-contract/src/work-messages'
import { refusedBecause, refusedSaying, type ConsoleOutcome } from '../lib/console-action-outcome'
import type { ConsolePullWork } from './console-pull-work'

export type PullAction = Exclude<
  Extract<ConsoleAction, { do: `pull.${string}` }>,
  { do: 'pull.create' }
>

export type ConsolePullDeps = {
  runtime: Pick<
    OrcaRuntimeService,
    | 'getRepoWorkItemByOwnerRepo'
    | 'getRepoPRChecks'
    | 'listRepoAssignableUsers'
    | 'addRepoIssueComment'
    | 'markRepoPRReadyForReview'
    | 'requestRepoPRReviewers'
    | 'rerunRepoPRChecks'
    | 'mergeRepoPR'
  >
  repos: () => readonly Pick<Repo, 'id' | 'gitRemoteIdentity'>[]
  /** Kairo's own record of it changed: read it again, and tell the console. */
  acted: (repo: string, branch: string | undefined, number: number) => void
}

type Place = { repo: string; slug: RepoSlug; number: number }
type Item = Exclude<
  NonNullable<Awaited<ReturnType<ConsolePullDeps['runtime']['getRepoWorkItemByOwnerRepo']>>>,
  'refused'
>

const GITHUB_SILENT = 'GitHub didn’t answer Kairo, or this sign-in can’t see it.'

export async function runPullAction(
  deps: ConsolePullDeps,
  work: ConsolePullWork,
  action: PullAction
): Promise<ConsoleOutcome> {
  if (!work.pullRequests.includes(action.url)) {
    return refusedBecause('not_found')
  }
  const place = placeOf(deps, work, action.url)
  if (!place) {
    return refusedSaying('invalid', 'No project on this computer is a copy of its repository.')
  }
  const { runtime } = deps
  const { repo, slug, number } = place
  if (action.do === 'pull.comment') {
    return said(await runtime.addRepoIssueComment(repo, number, action.text, slug, 'pr'))
  }
  const item = await runtime.getRepoWorkItemByOwnerRepo(repo, slug, number, 'pr')
  if (!item || item === 'refused') {
    return refusedSaying('failed', GITHUB_SILENT)
  }
  if (action.do === 'pull.open') {
    const pull = await opened(deps, place, item)
    return pull ? { ok: true, answer: { pull } } : refusedSaying('failed', GITHUB_SILENT)
  }
  if ('commit' in action && item.headSha !== action.commit) {
    const pull = await opened(deps, place, item)
    return refusedBecause('changed', pull ? { pull } : undefined)
  }
  const outcome = said(await act(runtime, place, action))
  if (outcome.ok) {
    deps.acted(repo, item.branchName, number)
  }
  return outcome
}

function act(
  runtime: ConsolePullDeps['runtime'],
  { repo, slug, number }: Place,
  action: Exclude<PullAction, { do: 'pull.open' | 'pull.comment' }>
): Promise<{ ok: true } | { ok: false; error: string }> {
  switch (action.do) {
    case 'pull.ready':
      return runtime.markRepoPRReadyForReview(repo, number, slug)
    case 'pull.review':
      return runtime.requestRepoPRReviewers(repo, number, action.people, slug)
    case 'pull.rerun':
      return runtime.rerunRepoPRChecks(repo, number, {
        headSha: action.commit,
        failedOnly: true,
        prRepo: slug
      })
    case 'pull.merge':
      return runtime.mergeRepoPR(repo, number, action.way, slug, action.commit)
  }
}

/** GitHub's own words on why not are the best there are. */
export const said = (result: { ok: true } | { ok: false; error: string }): ConsoleOutcome =>
  result.ok ? { ok: true } : refusedSaying('invalid', result.error)

/** The copy of its repository that the work has, or any other here: only its sign-in matters. */
function placeOf(deps: ConsolePullDeps, work: ConsolePullWork, url: string): Place | null {
  const link = parseGitHubIssueOrPRLink(url)
  if (link?.type !== 'pr') {
    return null
  }
  const { slug, number } = link
  const key = `${slug.host ?? 'github.com'}/${slug.owner}/${slug.repo}`.toLowerCase()
  const own = work.worktreeId ? splitWorktreeId(work.worktreeId)?.repoId : undefined
  const id =
    own ??
    deps.repos().find((repo) => repo.gitRemoteIdentity?.canonicalKey.toLowerCase() === key)?.id
  return id ? { repo: `id:${id}`, slug, number } : null
}

const STOPS: Readonly<
  Partial<Record<GitHubPRMergeStateKind, (typeof CONSOLE_MERGE_STOPS)[number]>>
> = {
  draft: 'draft',
  review_required: 'review',
  changes_requested: 'review',
  conflicts: 'conflicts',
  merge_queue: 'queue',
  merge_queue_auto_merge_on: 'queue',
  behind: 'behind',
  blocked: 'rules',
  merge_status_unavailable: 'unread',
  checking: 'unread'
}

async function opened(
  { runtime }: ConsolePullDeps,
  { repo, slug, number }: Place,
  item: Item
): Promise<ConsolePull | null> {
  const { headSha, state, branchName, baseRefName } = item
  if (!headSha) {
    return null
  }
  const isOpen = state === 'open' || state === 'draft'
  const [checks, people] = isOpen
    ? await Promise.all([
        runtime.getRepoPRChecks(repo, number, headSha, slug, { noCache: true }).catch(() => []),
        runtime.listRepoAssignableUsers(repo, slug).catch(() => [])
      ])
    : [[], []]
  const { kind, directMergeAvailable, viewerMergeDenied } = resolveGitHubPRMergeState(item)
  const stop = viewerMergeDenied ? 'no_access' : STOPS[kind]
  const review = WORK_PR_REVIEWS.find((known) => known.toUpperCase() === item.reviewDecision)
  const asked = (item.reviewRequests ?? []).map(({ login }) => login)
  const L = CONSOLE_PULL_LIMITS
  return {
    state,
    title: item.title,
    branch: branchName ?? '',
    base: baseRefName ?? '',
    commit: headSha,
    checks: checksOf(checks),
    ...(review ? { review } : {}),
    ...(item.mergeable === 'MERGEABLE' || item.mergeable === 'CONFLICTING'
      ? { conflicts: item.mergeable === 'CONFLICTING' }
      : {}),
    asked: asked.slice(0, L.people),
    people: people
      .map(({ login }) => login)
      .filter((login) => login !== item.author && !asked.includes(login))
      .slice(0, L.people),
    ways: directMergeAvailable ? waysOf(item) : [],
    ...(isOpen && stop ? { stop } : {})
  }
}

function waysOf({ mergeMethodSettings: settings }: Item): ConsoleMergeWay[] {
  // Unread settings leave the choice to GitHub, which refuses a way the repository doesn't allow.
  return settings
    ? CONSOLE_MERGE_WAYS.filter((way) => settings.allowedMethods[way]).sort(
        (a, b) => Number(b === settings.defaultMethod) - Number(a === settings.defaultMethod)
      )
    : [...CONSOLE_MERGE_WAYS]
}

const FAILED: ReadonlySet<PRCheckDetail['conclusion']> = new Set([
  'failure',
  'cancelled',
  'timed_out'
])

function checksOf(checks: readonly PRCheckDetail[]): ConsolePull['checks'] {
  const failed = checks.filter((check) => FAILED.has(check.conclusion))
  return {
    passed: checks.filter((check) => check.conclusion === 'success').length,
    running: checks.filter(
      ({ status, conclusion }) =>
        status !== 'completed' || conclusion === 'pending' || conclusion === 'action_required'
    ).length,
    failed: failed.slice(0, CONSOLE_PULL_LIMITS.checks).map(({ name }) => name)
  }
}
