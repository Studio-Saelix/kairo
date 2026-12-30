// A pull request made from the console, out of the branch that a piece of work left on this computer.
import type { HostedReviewCreationBlockedReason } from '../../shared/source-control/hosted-review/hosted-review-contracts'
import { splitWorktreeId } from '../../shared/worktree/id'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  CONSOLE_PULL_LIMITS,
  type ConsoleBranch
} from '../../../cloud/packages/connector-contract/src/console-pull-messages'
import type { ConsoleAction } from '../../../cloud/packages/connector-contract/src/console-action-messages'
import {
  refusedBecause,
  refusedSaying,
  type ConsoleOutcome
} from '../console-actions/console-action-outcome'
import type { ConsolePullWork } from './console-pull-work'
import { said } from './console-pull-actions'

export type BranchAction = Extract<ConsoleAction, { do: 'branch.open' | 'pull.create' }>

export type ConsoleBranchDeps = {
  runtime: Pick<
    OrcaRuntimeService,
    | 'getRuntimeGitStatus'
    | 'getRuntimeGitUpstreamStatus'
    | 'getHostedReviewCreationEligibility'
    | 'createHostedReview'
  >
  projectName: (repoId: string) => string
  acted: (repo: string, branch: string | undefined, number: number) => void
}

type Found = { repo: string; worktree: string; branch: ConsoleBranch }

const NOT_YET: Readonly<Record<NonNullable<HostedReviewCreationBlockedReason>, string>> = {
  dirty: 'Its branch has changes that aren’t committed. Commit and push them in Kairo first.',
  detached_head: 'Its workspace isn’t on a branch. Open it in Kairo to choose one.',
  default_branch: 'Its work is on the main branch itself. Give it a branch of its own in Kairo.',
  no_upstream: 'Its branch isn’t on GitHub yet. Push it in Kairo first.',
  needs_push: 'Its newest commits aren’t on GitHub yet. Push them in Kairo first.',
  needs_sync: 'Its branch on GitHub has commits this computer lacks. Pull them in Kairo first.',
  auth_required: 'Kairo isn’t signed in to GitHub on this computer.',
  fork_head_unsupported: 'Its branch is on a fork that Kairo can’t make a pull request from.',
  unsupported_provider: 'Its project isn’t on GitHub.',
  existing_review: 'Its branch already has a pull request.',
  base_not_on_remote: 'The branch it would merge into isn’t on GitHub.'
}

export async function runBranchAction(
  deps: ConsoleBranchDeps,
  work: ConsolePullWork,
  action: BranchAction
): Promise<ConsoleOutcome> {
  const found = await branchOf(deps, work)
  if ('ok' in found) {
    return found
  }
  const { repo, worktree, branch } = found
  if (action.do === 'branch.open') {
    return { ok: true, answer: { branch } }
  }
  if (branch.commit !== action.commit || branch.base !== action.base) {
    return refusedBecause('changed', { branch })
  }
  const made = await deps.runtime.createHostedReview({
    repoSelector: repo,
    worktreeSelector: worktree,
    provider: 'github',
    base: branch.base,
    head: branch.branch,
    title: action.title,
    body: action.body,
    draft: action.draft,
    useTemplate: false
  })
  if (!made.ok) {
    return said(made)
  }
  deps.acted(repo, branch.branch, made.number)
  return { ok: true, answer: { made: { name: `#${made.number}`, url: made.url } } }
}

async function branchOf(
  { runtime, projectName }: ConsoleBranchDeps,
  { worktreeId, issue }: ConsolePullWork
): Promise<Found | ConsoleOutcome> {
  const repoId = worktreeId ? splitWorktreeId(worktreeId)?.repoId : undefined
  if (!worktreeId || !repoId) {
    return refusedSaying('invalid', 'This work has no workspace of its own on this computer.')
  }
  const repo = `id:${repoId}`
  const worktree = `id:${worktreeId}`
  const status = await runtime.getRuntimeGitStatus(worktree)
  if (!status.branch || !status.head) {
    return refusedSaying('invalid', NOT_YET.detached_head)
  }
  const upstream = status.upstreamStatus ?? (await runtime.getRuntimeGitUpstreamStatus(worktree))
  const review = await runtime.getHostedReviewCreationEligibility({
    repoSelector: repo,
    worktreeSelector: worktree,
    branch: status.branch,
    hasUncommittedChanges: status.entries.length > 0,
    hasUpstream: upstream.hasUpstream,
    ahead: upstream.ahead,
    behind: upstream.behind,
    currentHeadOid: status.head
  })
  if (review.provider !== 'github') {
    return refusedSaying('invalid', NOT_YET.unsupported_provider)
  }
  if (!review.canCreate || !review.defaultBaseRef) {
    return review.blockedReason
      ? refusedSaying('invalid', NOT_YET[review.blockedReason])
      : refusedSaying('failed', 'Kairo couldn’t check this branch on GitHub. Try again.')
  }
  const { title, body } = CONSOLE_PULL_LIMITS
  const said = review.body?.trim() ?? ''
  // GitHub links the issue by this line, and closes it with the merge. The person sees it first.
  const closes = issue?.place.tool === 'github' ? `Closes ${issue.known.key}` : ''
  return {
    repo,
    worktree,
    branch: {
      repository: projectName(repoId),
      branch: review.head ?? status.branch.replace(/^refs\/heads\//, ''),
      base: review.defaultBaseRef,
      commit: status.head,
      title: sliceAtCodeUnitLimit(review.title?.trim() ?? '', title),
      body: sliceAtCodeUnitLimit([said, closes].filter(Boolean).join('\n\n'), body)
    }
  }
}
