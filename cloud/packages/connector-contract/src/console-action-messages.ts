import { z } from 'zod'
import { CONSOLE_CHAT_LIMITS, ConsoleChatFilesSchema } from './console-chat-messages.js'
import {
  CONSOLE_PULL_ACTIONS,
  CONSOLE_PULL_GROUPS,
  ConsoleBranchSchema,
  ConsoleIssueSchema,
  ConsoleMadeSchema,
  ConsolePlacesSchema,
  ConsolePullSchema
} from './console-pull-messages.js'

// What a person asks of a machine from Kairo Cloud's console (ADR-0014). Each action comes as one
// delivery on the machine's own queue, under a source of its own, so the machine can tell it from an
// outside conversation. The machine checks everything again and refuses what it no longer finds true.
export const CONSOLE_SOURCE = 'console'

// Groups of actions. A machine lists a group's feature in its hello only while its own switch is on.
export const CONSOLE_GROUP_FEATURES = {
  bots: 'console.bots',
  // Pull requests, and issues in every project tool.
  pulls: 'console.pulls'
} as const
export type ConsoleGroup = keyof typeof CONSOLE_GROUP_FEATURES

export const CONSOLE_ACTION_LIMITS = {
  id: 200,
  botName: 64,
  name: 200,
  text: 8_000,
  // An automation's instructions, or what a bot is for.
  document: 50_000,
  answers: 5,
  options: 8,
  schedule: 500,
  timezone: 100,
  version: 64,
  message: 500
} as const

const L = CONSOLE_ACTION_LIMITS
const Id = z.string().min(1).max(L.id)
const Hour = z.number().int().min(0).max(23)
const Minute = z.number().int().min(0).max(59)
const Version = z.string().min(1).max(L.version)
const ChatId = z.string().min(1).max(CONSOLE_CHAT_LIMITS.id)
const words = (max: number) => z.string().trim().min(1).max(max)

// Which of a bot's notices this machine sends its owner.
const Notifications = z.object({
  needsPermission: z.boolean(),
  taskComplete: z.boolean(),
  couldNotFinish: z.boolean()
})

// `custom` is a cron expression, or a rule Kairo wrote that none of the others can say.
export const ConsoleScheduleSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('hourly'), minute: Minute }),
  z.object({ kind: z.literal('daily'), hour: Hour, minute: Minute }),
  z.object({ kind: z.literal('weekdays'), hour: Hour, minute: Minute }),
  z.object({
    kind: z.literal('weekly'),
    day: z.number().int().min(0).max(6),
    hour: Hour,
    minute: Minute
  }),
  z.object({ kind: z.literal('custom'), text: words(L.schedule) })
])

const AutomationFields = {
  name: words(L.name),
  instructions: words(L.document),
  schedule: ConsoleScheduleSchema,
  timezone: z.string().min(1).max(L.timezone)
}

// One question's answer: the options picked, by index, or the person's own words, or both.
const Answer = z
  .object({
    options: z
      .array(
        z
          .number()
          .int()
          .min(0)
          .max(L.options - 1)
      )
      .max(L.options),
    text: words(L.text).optional()
  })
  .refine((answer) => answer.options.length > 0 || answer.text !== undefined)

export const ConsoleActionSchema = z.discriminatedUnion('do', [
  z.object({
    do: z.literal('bot.message'),
    botId: Id,
    // One of its other chats; its home chat where absent.
    chatId: ChatId.optional(),
    text: words(L.text),
    // Read it in the middle of the running turn instead of at the next step.
    now: z.literal(true).optional()
  }),
  z.object({ do: z.literal('bot.pause'), botId: Id, paused: z.boolean() }),
  z.object({ do: z.literal('bot.open'), botId: Id }),
  z
    .object({
      do: z.literal('bot.update'),
      botId: Id,
      name: words(L.botName).optional(),
      notifications: Notifications.optional(),
      // What the bot is for, with the version it was opened at.
      purpose: z.object({ text: z.string().max(L.document), version: Version }).optional()
    })
    .refine(
      (bot) =>
        bot.name !== undefined || bot.notifications !== undefined || bot.purpose !== undefined
    ),
  // Shows one chat to the page that asked, until no page has it open. Nothing of it is stored.
  z.object({ do: z.literal('chat.open'), botId: Id, chatId: ChatId.optional(), watchId: z.uuid() }),
  z.object({ do: z.literal('chat.stop'), botId: Id, chatId: ChatId, turnId: ChatId }),
  // Something written while the bot was busy: read it now, or take it back.
  z.object({
    do: z.literal('chat.queued'),
    botId: Id,
    chatId: ChatId,
    messageId: ChatId,
    now: z.boolean()
  }),
  // Lists the files that going back would change.
  z.object({ do: z.literal('chatfiles.open'), botId: Id, chatId: ChatId, itemId: ChatId }),
  z.object({
    do: z.literal('chat.back'),
    botId: Id,
    chatId: ChatId,
    itemId: ChatId,
    epoch: ChatId,
    // Restores the files too, exactly the ones listed under this version.
    files: Version.optional()
  }),
  z.object({
    do: z.literal('question.answer'),
    itemId: Id,
    questionId: Id,
    answers: z.array(Answer).min(1).max(L.answers)
  }),
  // Reads one automation (or bot, above) while someone has it open. The answer is never stored.
  z.object({ do: z.literal('automation.open'), automationId: Id }),
  z.object({ do: z.literal('automation.create'), botId: Id, ...AutomationFields }),
  z.object({
    do: z.literal('automation.update'),
    automationId: Id,
    // The version it was opened at. The machine refuses the edit once that isn't the current one.
    version: Version,
    ...AutomationFields,
    // Absent when nobody touched it: an automation can start on events, with no schedule at all.
    schedule: ConsoleScheduleSchema.optional()
  }),
  z.object({ do: z.literal('automation.pause'), automationId: Id, paused: z.boolean() }),
  z.object({ do: z.literal('automation.run'), automationId: Id }),
  z.object({ do: z.literal('automation.stop'), automationId: Id, runId: Id }),
  z.object({ do: z.literal('automation.delete'), automationId: Id }),
  ...CONSOLE_PULL_ACTIONS
])

export type ConsoleAction = z.infer<typeof ConsoleActionSchema>
export type ConsoleActionName = ConsoleAction['do']
export type ConsoleSchedule = z.infer<typeof ConsoleScheduleSchema>

export const CONSOLE_ACTION_GROUPS = {
  'bot.message': 'bots',
  'bot.pause': 'bots',
  'bot.open': 'bots',
  'bot.update': 'bots',
  'chat.open': 'bots',
  'chat.stop': 'bots',
  'chat.queued': 'bots',
  'chat.back': 'bots',
  'chatfiles.open': 'bots',
  'question.answer': 'bots',
  'automation.open': 'bots',
  'automation.create': 'bots',
  'automation.update': 'bots',
  'automation.pause': 'bots',
  'automation.run': 'bots',
  'automation.stop': 'bots',
  'automation.delete': 'bots',
  ...CONSOLE_PULL_GROUPS
} as const satisfies Record<ConsoleActionName, ConsoleGroup>

// Why a machine refused. The console words these; it shows any other reason as a plain refusal.
export const CONSOLE_REFUSALS = [
  // Its owner turned the group off.
  'switched_off',
  'not_found',
  // Someone answered first, or the bot moved on.
  'question_closed',
  // Edited on the machine since it was opened. The answer holds what it says now.
  'changed',
  'not_running',
  // Going back waits until the chat is idle.
  'busy',
  // This chat, or its agent, can't do it.
  'unsupported',
  'too_long',
  // The machine's own words follow in `message`.
  'invalid',
  'failed'
] as const
export type ConsoleRefusal = (typeof CONSOLE_REFUSALS)[number]

export const ConsoleAutomationSchema = z.object({
  name: z.string(),
  instructions: z.string(),
  // Null when only events start it.
  schedule: ConsoleScheduleSchema.nullable(),
  timezone: z.string(),
  version: Version
})
export const ConsoleBotSchema = z.object({
  name: z.string(),
  notifications: Notifications,
  purpose: z.object({ text: z.string(), version: Version })
})
export type ConsoleAutomation = z.infer<typeof ConsoleAutomationSchema>
export type ConsoleBot = z.infer<typeof ConsoleBotSchema>

// What a machine's answer to an action carries beside its outcome. The cloud hands it to the page
// that asked and stores none of it.
export const ConsoleAnswerSchema = z.object({
  automation: ConsoleAutomationSchema.optional(),
  bot: ConsoleBotSchema.optional(),
  files: ConsoleChatFilesSchema.optional(),
  pull: ConsolePullSchema.optional(),
  branch: ConsoleBranchSchema.optional(),
  issue: ConsoleIssueSchema.optional(),
  places: ConsolePlacesSchema.optional(),
  made: ConsoleMadeSchema.optional(),
  message: z.string().max(L.message).optional()
})
export type ConsoleAnswer = z.infer<typeof ConsoleAnswerSchema>
