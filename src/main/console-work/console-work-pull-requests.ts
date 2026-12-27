// What the console says about a pull request: the facts Kairo last read from GitHub, with their time.
import {
  WORK_LIMITS,
  WORK_PR_CHECKS,
  WORK_PR_REVIEWS,
  type WorkPullRequest
} from '../../../cloud/packages/connector-contract/src/work-messages'
import type { PRInfo } from '../../shared/github/pull-requests/pull-request-types'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'

type PullRequestCache = Readonly<Record<string, { data: PRInfo | null; fetchedAt: number }>>

export type ConsolePullRequests = (
  known: Pick<WorkPullRequest, 'ref' | 'url' | 'state'>
) => WorkPullRequest

export function consolePullRequests(cache: PullRequestCache): ConsolePullRequests {
  const byUrl = new Map<string, { data: PRInfo; fetchedAt: number }>()
  for (const { data, fetchedAt } of Object.values(cache)) {
    if (data && fetchedAt > (byUrl.get(data.url)?.fetchedAt ?? -1)) {
      byUrl.set(data.url, { data, fetchedAt })
    }
  }
  return (known) => {
    const read = byUrl.get(known.url)
    if (!read) {
      return known
    }
    const { data, fetchedAt } = read
    const title = sliceAtCodeUnitLimit(data.title.replace(/\s+/g, ' ').trim(), WORK_LIMITS.title)
    const checks = WORK_PR_CHECKS.find((status) => status === data.checksStatus)
    const review = WORK_PR_REVIEWS.find(
      (decision) => decision.toUpperCase() === data.reviewDecision
    )
    return {
      ...known,
      state: data.state,
      ...(title ? { title } : {}),
      ...(checks ? { checks } : {}),
      ...(review ? { review } : {}),
      ...(data.mergeable === 'UNKNOWN' ? {} : { conflicts: data.mergeable === 'CONFLICTING' }),
      readAt: fetchedAt
    }
  }
}
