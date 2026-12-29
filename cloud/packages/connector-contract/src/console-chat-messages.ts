import { z } from 'zod'

// One of a bot's chats, passed from its machine to the console page that has it open (ADR-0012). The
// cloud holds it in memory while a page looks at it and stores none of it. The machine sends words
// that were said, and of everything else only what kind of step it was.
export const CONNECTOR_CHAT_PATH = '/v1/connector/chat'

// Listed in a hello, beside its group, by a machine that can show its chats.
export const CONSOLE_CHAT_FEATURE = 'console.chats'

// A machine says that it still follows the chat at least this often, and the answer tells it to stop.
export const CONSOLE_CHAT_BEAT_MS = 15_000

export const CONSOLE_CHAT_LIMITS = {
  id: 512,
  title: 200,
  name: 120,
  text: 16_000,
  items: 400,
  // All items of one chat together, as JSON: its oldest ones stay on the machine past it, and one
  // update that carries everything still fits a request.
  allBytes: 600_000,
  workers: 40,
  queued: 20,
  queuedText: 2_000,
  chats: 30,
  files: 200,
  path: 400
} as const

const L = CONSOLE_CHAT_LIMITS
const Id = z.string().min(1).max(L.id)
const At = z.number().int().nonnegative()
const Name = z.string().min(1).max(L.name)
const Count = z.number().int().nonnegative()

export const CONSOLE_CHAT_STEPS = [
  'read',
  'edit',
  'search',
  'list',
  'command',
  'web',
  'browser',
  'app',
  'worker',
  'plan',
  'tool'
] as const
export type ConsoleChatStep = (typeof CONSOLE_CHAT_STEPS)[number]

const ItemFields = {
  id: Id,
  at: At,
  // The worker that did it; the bot itself where absent.
  worker: Id.optional()
}

export const ConsoleChatItemSchema = z.discriminatedUnion('kind', [
  z.object({
    ...ItemFields,
    kind: z.literal('said'),
    // `other` is another bot or a teammate, by name.
    by: z.enum(['you', 'bot', 'other']),
    name: Name.optional(),
    text: z.string().max(L.text),
    // Still being written.
    live: z.literal(true).optional(),
    // The rest of it is only on the machine.
    cut: z.literal(true).optional(),
    // The chat can go back to just before this message.
    back: z.literal(true).optional()
  }),
  z.object({
    ...ItemFields,
    kind: z.literal('step'),
    step: z.enum(CONSOLE_CHAT_STEPS),
    // The bare name of the file or tool, never a folder, a command or anything else it was given.
    name: Name.optional(),
    state: z.enum(['running', 'done', 'failed', 'stopped']),
    endedAt: At.optional(),
    added: Count.optional(),
    removed: Count.optional()
  }),
  // It asks something that is answered in Kairo, or something went wrong.
  z.object({
    ...ItemFields,
    kind: z.literal('note'),
    note: z.enum(['asks', 'problem', 'stopped', 'cleared', 'shortened']),
    text: z.string().max(L.text).optional(),
    open: z.literal(true).optional()
  })
])
export type ConsoleChatItem = z.infer<typeof ConsoleChatItemSchema>

export const ConsoleChatStateSchema = z.object({
  // Null before the bot's first message.
  chatId: Id.nullable(),
  title: z.string().max(L.title).nullable(),
  // Where going back starts from. The machine refuses once it isn't the current one.
  epoch: z.string().max(L.id).nullable(),
  // The turn that runs now.
  turn: z.object({ id: Id, startedAt: At }).nullable(),
  // Whether this chat's agent can go back at all.
  goesBack: z.boolean(),
  model: Name.nullable(),
  context: z.object({ percent: z.number().min(0), window: Count.optional() }).nullable(),
  workers: z
    .array(
      z.object({
        id: Id,
        name: Name,
        state: z.enum(['working', 'done', 'failed', 'stopped', 'quiet']),
        doing: z.enum(CONSOLE_CHAT_STEPS).optional(),
        tokens: Count.optional(),
        startedAt: At.optional(),
        endedAt: At.optional()
      })
    )
    .max(L.workers),
  // Written while the bot was busy; it reads these at its next step.
  queued: z.array(z.object({ id: Id, text: z.string().max(L.queuedText) })).max(L.queued),
  // The bot's chats, newest first. The home one is where messages go when none is named.
  chats: z
    .array(
      z.object({ id: Id, title: z.string().max(L.title).nullable(), at: At, home: z.boolean() })
    )
    .max(L.chats),
  // Older items than these are only on the machine.
  hasOlder: z.boolean()
})
export type ConsoleChatState = z.infer<typeof ConsoleChatStateSchema>
export type ConsoleChatWorker = ConsoleChatState['workers'][number]

export const ConsoleChatUpdateSchema = z.object({
  v: z.literal(1),
  // The page's request this answers.
  watchId: z.uuid(),
  seq: Count,
  // Absent where nothing about it changed. Always there at seq 0.
  state: ConsoleChatStateSchema.optional(),
  // Every item's id in order, where that changed.
  order: z.array(Id).max(L.items).optional(),
  // New and changed items only.
  items: z.array(ConsoleChatItemSchema).max(L.items),
  // The machine stops here.
  ended: z.enum(['switched_off', 'gone']).optional()
})
export type ConsoleChatUpdate = z.infer<typeof ConsoleChatUpdateSchema>

export const ConsoleChatAnswerSchema = z.object({
  // False once no page has the chat open: the machine sends nothing more.
  watching: z.boolean(),
  // The cloud lost its place, so the next update carries everything.
  whole: z.literal(true).optional()
})
export type ConsoleChatAnswer = z.infer<typeof ConsoleChatAnswerSchema>

// The files that going back would change, before anyone says yes.
export const ConsoleChatFilesSchema = z.object({
  // What was listed. The machine refuses if the list would differ by then.
  version: z.string().min(1).max(64),
  files: z
    .array(z.object({ path: z.string().min(1).max(L.path), change: z.enum(['restore', 'remove']) }))
    .max(L.files),
  total: Count
})
export type ConsoleChatFiles = z.infer<typeof ConsoleChatFilesSchema>
