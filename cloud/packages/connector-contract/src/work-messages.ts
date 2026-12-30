import { z } from 'zod'

// What a machine's bots are doing, for Kairo Cloud's console (ADR-0012). A machine asks with GET
// whether the cloud takes it, then PUTs reports: one whole (seq 0) and afterwards only what changed.
// An empty report every CONNECTOR_WORK_HEARTBEAT_MS says that what the cloud holds is still true.
export const CONNECTOR_WORK_PATH = '/v1/connector/work'
export const CONNECTOR_WORK_HEARTBEAT_MS = 60_000
// What a cloud's answer to GET lists beyond bots and work. An older one lists nothing, and refuses a
// whole report over one record it doesn't know.
export const CONNECTOR_WORK_AUTOMATIONS = 'automations'

export const WORK_LIMITS = {
  records: 500,
  id: 200,
  title: 200,
  waitsFor: 200,
  steps: 20,
  links: 20,
  questionText: 2_000,
  questionParts: 5,
  prompt: 500,
  options: 8,
  option: 150,
  url: 2_048
} as const

const L = WORK_LIMITS
const Id = z.string().min(1).max(L.id)
const Title = z.string().min(1).max(L.title)
const Time = z.number().int().nonnegative()
const Link = z.url({ protocol: /^https?$/ }).max(L.url)

export const WORK_STATES = [
  'planned',
  'working',
  'waiting',
  'needs_you',
  'done',
  'failed',
  'canceled'
] as const
export const WORK_BOT_STATES = ['working', 'needs_you', 'available', 'paused'] as const
export const WORK_PR_CHECKS = ['success', 'pending', 'failure', 'neutral'] as const
export const WORK_PR_REVIEWS = ['approved', 'changes_requested', 'review_required'] as const
// What a state means, whichever tool it is in: each names its states itself.
export const WORK_ISSUE_STATES = [
  'backlog',
  'unstarted',
  'started',
  'completed',
  'canceled'
] as const
export const WORK_TOOL_ACTIONS = ['create', 'move', 'comment', 'link_pull_request'] as const

// Who caused a record: a bot, a person, or Kairo itself.
const Cause = z.object({
  kind: z.enum(['bot', 'person', 'kairo']),
  id: Id.optional(),
  name: Title.optional()
})

// The project tool something lives in, as its machine names it, so a new one needs no change here. An
// older Kairo names none, and knows only Miotsu.
const Tool = z.object({ id: Id, name: Title })
// And what a machine can do with an issue there, in WORK_TOOL_ACTIONS' words or newer ones.
export const WorkHostToolsSchema = z
  .array(Tool.extend({ allows: z.array(Id).max(L.links) }))
  .max(L.links)

const Question = z.object({
  text: z.string().max(L.questionText),
  // Names this very question, so an answer to one the bot has moved on from is refused.
  id: Id.optional(),
  // The bot said that every answer can be undone. Without it the console asks for a code.
  undoable: z.literal(true).optional(),
  parts: z
    .array(
      z.object({
        prompt: z.string().min(1).max(L.prompt),
        options: z.array(z.string().min(1).max(L.option)).max(L.options),
        recommended: z.number().int().nonnegative().optional(),
        multi: z.literal(true).optional()
      })
    )
    .max(L.questionParts)
})

const Bot = z.object({
  kind: z.literal('bot'),
  id: Id,
  cause: Cause,
  name: Title,
  state: z.enum(WORK_BOT_STATES)
})

// objective: an objective from a project tool that this machine runs. task: one of its issues. item: what a bot keeps on
// its own list for its owner.
const Work = z.object({
  kind: z.enum(['objective', 'task', 'item']),
  id: Id,
  cause: Cause,
  title: Title,
  state: z.enum(WORK_STATES),
  // The tool an objective comes from.
  tool: Tool.optional(),
  number: z.number().int().positive().optional(),
  parentId: Id.optional(),
  botId: Id.optional(),
  handedBy: Title.optional(),
  waitsFor: z.string().min(1).max(L.waitsFor).optional(),
  waitsOn: z.array(Id).max(L.links).optional(),
  // A task: every step it comes after, whether that one is done or not.
  after: z.array(Id).max(L.links).optional(),
  steps: z
    .array(
      z.object({ title: Title.optional(), agent: Title.optional(), state: z.enum(WORK_STATES) })
    )
    .max(L.steps)
    .optional(),
  pullRequests: z
    .array(
      z.object({
        ref: Title,
        url: Link,
        state: z.enum(['open', 'draft', 'merged', 'closed']).optional(),
        title: Title.optional(),
        checks: z.enum(WORK_PR_CHECKS).optional(),
        review: z.enum(WORK_PR_REVIEWS).optional(),
        conflicts: z.boolean().optional(),
        // When the machine read these facts from GitHub.
        readAt: Time.optional()
      })
    )
    .max(L.links)
    .optional(),
  issue: z
    .object({
      key: Title,
      tool: Tool.optional(),
      title: Title.optional(),
      url: Link.optional(),
      // The project it is in, by name.
      project: Title.optional(),
      state: z.object({ name: Title, type: z.enum(WORK_ISSUE_STATES).optional() }).optional(),
      // When the machine read its state from its tool.
      readAt: Time.optional()
    })
    .optional(),
  question: Question.optional(),
  createdAt: Time,
  changedAt: Time,
  closedAt: Time.optional()
})

export const WORK_RUN_STATES = ['running', 'done', 'failed', 'stopped', 'skipped'] as const

// Sent only to a cloud whose offer lists CONNECTOR_WORK_AUTOMATIONS. Its instructions never are.
const Automation = z.object({
  kind: z.literal('automation'),
  id: Id,
  cause: Cause,
  title: Title,
  state: z.enum(['on', 'paused']),
  botId: Id.optional(),
  // The project it runs in, for one that no bot runs.
  project: Title.optional(),
  // When it runs, in words, and what else starts it.
  schedule: Title.optional(),
  events: z.array(Title).max(L.links).optional(),
  nextRunAt: Time.optional(),
  lastRun: z
    .object({
      id: Id,
      state: z.enum(WORK_RUN_STATES),
      startedAt: Time,
      // A person started it, by hand.
      byHand: z.literal(true).optional(),
      // Its agent works where the machine can stop it without stopping anything else.
      canStop: z.literal(true).optional()
    })
    .optional(),
  changedAt: Time
})

export const WorkRecordSchema = z.discriminatedUnion('kind', [Bot, Work, Automation])

export const WorkReportSchema = z
  .object({
    v: z.literal(1),
    // One run of reports: a new epoch starts at seq 0, which replaces everything the cloud holds.
    epoch: z.uuid(),
    seq: z.number().int().nonnegative(),
    records: z.array(WorkRecordSchema).max(L.records),
    removed: z.array(Id).max(L.records),
    // Records that didn't fit, so the console can say that it shows only part.
    leftOut: z.number().int().nonnegative(),
    // The machine itself: its name, false where it only shows another machine's work, and whether its
    // owner lets the console act on its bots (an older Kairo doesn't say, since it can't). groups: every
    // group of actions its owner turned on, by the contract's names. tools: the project tools it is
    // signed in to.
    host: z
      .object({
        name: Title,
        runsWork: z.boolean(),
        takesActions: z.boolean().optional(),
        groups: z.array(Id).max(L.links).optional(),
        tools: WorkHostToolsSchema.optional()
      })
      .optional()
  })
  .refine((report) => {
    const ids = [...report.records.map((record) => record.id), ...report.removed]
    return new Set(ids).size === ids.length
  })

export type WorkRecord = z.infer<typeof WorkRecordSchema>
export type WorkItemRecord = z.infer<typeof Work>
export type WorkBotRecord = z.infer<typeof Bot>
export type WorkAutomationRecord = z.infer<typeof Automation>
export type WorkPullRequest = NonNullable<WorkItemRecord['pullRequests']>[number]
export type WorkIssue = NonNullable<WorkItemRecord['issue']>
export type WorkTool = z.infer<typeof Tool>
export type WorkHostTools = z.infer<typeof WorkHostToolsSchema>
export type WorkQuestion = z.infer<typeof Question>
export type WorkState = (typeof WORK_STATES)[number]
export type WorkBotState = (typeof WORK_BOT_STATES)[number]
export type WorkReport = z.infer<typeof WorkReportSchema>
