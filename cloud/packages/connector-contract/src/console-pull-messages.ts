import { z } from 'zod'
import { WORK_LIMITS, WORK_PR_REVIEWS } from './work-messages.js'

// Pull requests and issues from the console (ADR-0014). Each one is named by the work it belongs to, as
// the machine reported it, so the machine acts only on what is in its own work.
export const CONSOLE_PULL_LIMITS = {
  title: 250,
  body: 20_000,
  comment: 8_000,
  // A branch, a commit, or a place to make an issue in.
  id: 2_048,
  people: 100,
  reviewers: 15,
  checks: 50,
  states: 100,
  places: 200
} as const

const L = CONSOLE_PULL_LIMITS
const Id = z.string().min(1).max(L.id)
const words = (max: number) => z.string().trim().min(1).max(max)
const WorkId = z.string().min(1).max(WORK_LIMITS.id)
const ToolId = z.string().min(1).max(WORK_LIMITS.id)
const Commit = z.string().regex(/^[0-9a-f]{40,64}$/)
const Url = z.url({ protocol: /^https?$/ }).max(WORK_LIMITS.url)

export const CONSOLE_MERGE_WAYS = ['merge', 'squash', 'rebase'] as const
const Way = z.enum(CONSOLE_MERGE_WAYS)

const Pull = { workId: WorkId, url: Url }
// The issue by its key too: a work's issue can be another one by the time the machine reads this.
const Issue = { workId: WorkId, key: words(WORK_LIMITS.title) }

export const CONSOLE_PULL_ACTIONS = [
  z.object({ do: z.literal('pull.open'), ...Pull }),
  z.object({ do: z.literal('pull.comment'), ...Pull, text: words(L.comment) }),
  z.object({ do: z.literal('pull.ready'), ...Pull }),
  z.object({
    do: z.literal('pull.review'),
    ...Pull,
    people: z.array(words(WORK_LIMITS.title)).min(1).max(L.reviewers)
  }),
  // Only the checks that failed, on this commit.
  z.object({ do: z.literal('pull.rerun'), ...Pull, commit: Commit }),
  // The machine refuses once this isn't the newest commit.
  z.object({ do: z.literal('pull.merge'), ...Pull, commit: Commit, way: Way }),
  // Reads the branch that a pull request would be made from.
  z.object({ do: z.literal('branch.open'), workId: WorkId }),
  z.object({
    do: z.literal('pull.create'),
    workId: WorkId,
    commit: Commit,
    base: Id,
    title: words(L.title),
    body: z.string().max(L.body),
    draft: z.boolean()
  }),
  z.object({ do: z.literal('issue.open'), ...Issue }),
  // Both by the names and ids that opening it gave. The machine refuses once it is no longer in `from`.
  z.object({ do: z.literal('issue.move'), ...Issue, from: words(WORK_LIMITS.title), to: Id }),
  z.object({ do: z.literal('issue.comment'), ...Issue, text: words(L.comment) }),
  // Links one of the same work's pull requests.
  z.object({ do: z.literal('issue.link'), ...Issue, url: Url }),
  z.object({ do: z.literal('places.open'), tool: ToolId }),
  z.object({
    do: z.literal('issue.create'),
    tool: ToolId,
    place: Id,
    title: words(L.title),
    text: z.string().max(L.body)
  })
] as const

export const CONSOLE_PULL_GROUPS = {
  'pull.open': 'pulls',
  'pull.comment': 'pulls',
  'pull.ready': 'pulls',
  'pull.review': 'pulls',
  'pull.rerun': 'pulls',
  'pull.merge': 'pulls',
  'pull.create': 'pulls',
  'branch.open': 'pulls',
  'issue.open': 'pulls',
  'issue.move': 'pulls',
  'issue.comment': 'pulls',
  'issue.link': 'pulls',
  'issue.create': 'pulls',
  'places.open': 'pulls'
} as const

// Why GitHub won't merge an open one now. `rules` is any other rule of its base branch.
export const CONSOLE_MERGE_STOPS = [
  'draft',
  'conflicts',
  'review',
  'behind',
  'rules',
  'queue',
  'no_access',
  'unread'
] as const

export const ConsolePullSchema = z.object({
  state: z.enum(['open', 'draft', 'merged', 'closed']),
  title: z.string(),
  branch: z.string(),
  base: z.string(),
  commit: Commit,
  checks: z.object({
    passed: z.number().int().nonnegative(),
    running: z.number().int().nonnegative(),
    // By name.
    failed: z.array(z.string()).max(L.checks)
  }),
  review: z.enum(WORK_PR_REVIEWS).optional(),
  conflicts: z.boolean().optional(),
  // Who was asked, and who else can be.
  asked: z.array(z.string()).max(L.people),
  people: z.array(z.string()).max(L.people),
  // The repository's usual way first, and none while something stops it.
  ways: z.array(Way).max(CONSOLE_MERGE_WAYS.length),
  stop: z.enum(CONSOLE_MERGE_STOPS).optional()
})
export const ConsoleBranchSchema = z.object({
  repository: z.string(),
  branch: z.string(),
  base: z.string(),
  commit: Commit,
  title: z.string(),
  body: z.string()
})
export const ConsoleIssueSchema = z.object({
  title: z.string(),
  state: z.string(),
  // Where it can go from there.
  states: z.array(z.object({ id: Id, name: z.string() })).max(L.states)
})
export const ConsolePlacesSchema = z
  .array(z.object({ id: Id, name: z.string() }))
  .max(L.places)
// What was just made, where someone can look at it.
export const ConsoleMadeSchema = z.object({ name: z.string(), url: Url })

export type ConsolePull = z.infer<typeof ConsolePullSchema>
export type ConsoleBranch = z.infer<typeof ConsoleBranchSchema>
export type ConsoleIssue = z.infer<typeof ConsoleIssueSchema>
export type ConsolePlaces = z.infer<typeof ConsolePlacesSchema>
export type ConsoleMade = z.infer<typeof ConsoleMadeSchema>
export type ConsoleMergeWay = (typeof CONSOLE_MERGE_WAYS)[number]
