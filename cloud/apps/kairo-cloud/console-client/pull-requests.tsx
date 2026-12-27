import type { ReactNode } from 'react'
import type { WorkEntry } from './console-data.js'
import { State, type Tone } from './console-icons.js'
import { count } from './console-text.js'
import { mention } from './entity-mention.js'
import { Outside } from './page-parts.js'
import { When } from './work-parts.js'

type PullRequest = NonNullable<WorkEntry['pullRequests']>[number]

const CHECKS = {
  success: { tone: 'good', word: 'Pass', short: 'checks pass' },
  pending: { tone: 'wait', word: 'Running', short: 'checks running' },
  failure: { tone: 'bad', word: 'Fail', short: 'checks fail' },
  neutral: { tone: 'quiet', word: 'None ran', short: null }
} as const satisfies Record<NonNullable<PullRequest['checks']>, { tone: Tone; word: string; short: string | null }>

const REVIEWS = {
  approved: { tone: 'good', word: 'Approved' },
  changes_requested: { tone: 'warn', word: 'Changes requested' },
  review_required: { tone: 'todo', word: 'Needs a review' }
} as const satisfies Record<NonNullable<PullRequest['review']>, { tone: Tone; word: string }>

const CONFLICTS = { tone: 'bad', word: 'With its base branch' } as const
const NO_CONFLICTS = { tone: 'good', word: 'None' } as const

const UNREAD = { tone: 'away', words: 'Not read yet' } as const
const STATES = {
  open: { tone: 'good', words: 'Open' },
  draft: { tone: 'todo', words: 'Draft' },
  merged: { tone: 'done', words: 'Merged' },
  closed: { tone: 'quiet', words: 'Closed' }
} as const
const WORST: readonly Tone[] = ['bad', 'warn', 'wait', 'todo', 'good', 'quiet']

/** What stands between it and a merge, in one line whose mark is that of the worst part. */
function standing(pr: PullRequest): { tone: Tone; words: string } {
  if (pr.state === undefined) {
    return UNREAD
  }
  if (pr.state === 'merged' || pr.state === 'closed') {
    return STATES[pr.state]
  }
  const checks = pr.checks === undefined ? undefined : CHECKS[pr.checks]
  const review = pr.review === undefined ? undefined : REVIEWS[pr.review]
  const tones: Tone[] = [
    pr.conflicts === true ? 'bad' : 'quiet',
    checks?.tone ?? 'quiet',
    review?.tone ?? 'quiet',
    pr.state === 'draft' ? 'todo' : 'quiet'
  ]
  const words = [
    STATES[pr.state].words,
    ...(pr.conflicts === true ? ['conflicts'] : []),
    ...(checks?.short == null ? [] : [checks.short]),
    ...(review === undefined ? [] : [review.word.toLowerCase()])
  ]
  return { tone: WORST.find((tone) => tones.includes(tone)) ?? 'quiet', words: words.join(', ') }
}

/** The parts of that line one by one, for a pull request that can still change. */
export function pullRequestFacts(pr: PullRequest): { label: string; tone: Tone; word: string }[] {
  if (pr.state !== 'open' && pr.state !== 'draft') {
    return []
  }
  const facts = [
    ['Checks', pr.checks && CHECKS[pr.checks]],
    ['Review', pr.review && REVIEWS[pr.review]],
    ['Conflicts', pr.conflicts === undefined ? undefined : pr.conflicts ? CONFLICTS : NO_CONFLICTS]
  ] as const
  return facts.flatMap(([label, fact]) => (fact ? [{ label, tone: fact.tone, word: fact.word }] : []))
}

export function PullRequestState({ pr }: { pr: PullRequest }): ReactNode {
  const { tone, words } = pr.state === undefined ? UNREAD : STATES[pr.state]
  return <State tone={tone}>{words}</State>
}

function Standing({ pr }: { pr: PullRequest }): ReactNode {
  const { tone, words } = standing(pr)
  return <State tone={tone}>{words}</State>
}

export function PullRequests({ entry }: { entry: WorkEntry }): ReactNode {
  return entry.pullRequests === undefined ? null : (
    <section>
      <h3>{count(entry.pullRequests.length, 'pull request')}</h3>
      <ul className="pull-requests">
        {entry.pullRequests.map((pr) => (
          <li key={pr.url}>
            {pr.title !== undefined && <strong>{pr.title}</strong>}
            <Outside href={pr.url}>{pr.ref}</Outside>
            <Standing pr={pr} />
            {pr.readAt !== undefined && (
              <small>
                Read from GitHub <When at={pr.readAt} />
              </small>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

/** The numbers alone, in a list of steps: the card saves opening each step to see how it stands. */
export function PullRequestNumbers({ entry }: { entry: WorkEntry }): ReactNode {
  return entry.pullRequests?.map((pr) => (
    <span key={pr.url}>
      ,{' '}
      <span {...mention({ kind: 'pull-request', machineId: entry.machineId, id: entry.id, url: pr.url })}>
        {pr.ref.replace(/^.*#/, '#')}
      </span>
    </span>
  ))
}
