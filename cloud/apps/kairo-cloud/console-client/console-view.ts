import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { readStored, store } from './browser-storage.js'
import type { Target } from './console-routes.js'

export type InboxBox = 'all' | 'decisions' | 'updates' | 'snoozed'
export type AutomationKind = 'all' | 'schedule' | 'wait' | 'event' | 'webhook'
export type Talk = 'page' | 'bots'

const SEEN_KEY = 'kairo-cloud-seen'
const SNOOZED_KEY = 'kairo-cloud-snoozed'
const LOOKED_KEY = 'kairo-cloud-looked'
const TALK_KEY = 'kairo-cloud-talk'

/** What this browser remembers of the inbox: what was read, and what comes back tomorrow. */
type Remembered = Readonly<{
  readUntil: number
  read: readonly string[]
}>

type SentMessage = Readonly<{ text: string; note: string }>
export const targetKey = ({ machineId, id }: Target): string => `${machineId}/${id}`

type ConsoleView = Readonly<{
  /** Only this project's work, or everything while empty. */
  project: string
  setProject: (project: string) => void
  box: InboxBox
  setBox: (box: InboxBox) => void
  /** Only this computer's part of the inbox, or every computer's while empty. */
  boxHost: string
  setBoxHost: (machineId: string) => void
  automationKind: AutomationKind
  setAutomationKind: (kind: AutomationKind) => void
  talk: Talk
  setTalk: (talk: Talk) => void
  /** The bot whose chat the side shows. */
  chat: Target | null
  setChat: (bot: Target) => void
  /** What was answered on this visit, by question. The cloud itself never keeps the words. */
  answers: Readonly<Record<string, string>>
  noteAnswer: (questionKey: string, words: string) => void
  /** What was written to a bot on this visit. Neither is this kept anywhere but in its own chat. */
  messages: Readonly<Record<string, readonly SentMessage[]>>
  noteMessage: (bot: Target, text: string, note: string) => void
  /** When this browser last had the console open, before this visit. */
  lookedAt: number
  isRead: (key: string, at: number) => boolean
  markRead: (keys: readonly string[] | 'all') => void
  isSnoozed: (key: string) => boolean
  snooze: (key: string) => void
}>

const DAY_MS = 24 * 60 * 60 * 1000

function rememberedLook(): number {
  const stored = readStored(LOOKED_KEY)
  return typeof stored === 'number' ? stored : Date.now() - DAY_MS
}

function rememberedReads(): Remembered {
  const stored = readStored(SEEN_KEY)
  const { readUntil, read } = (
    typeof stored === 'object' && stored !== null ? stored : {}
  ) as Partial<Remembered>
  return {
    readUntil: typeof readUntil === 'number' ? readUntil : 0,
    read: Array.isArray(read) ? read.filter((key): key is string => typeof key === 'string') : []
  }
}

function rememberedSnoozes(): Readonly<Record<string, number>> {
  const stored = readStored(SNOOZED_KEY)
  const entries = typeof stored === 'object' && stored !== null ? Object.entries(stored) : []
  return Object.fromEntries(
    entries.filter(
      (entry): entry is [string, number] => typeof entry[1] === 'number' && entry[1] > Date.now()
    )
  )
}

/** Tomorrow at 9, where the person is. */
function tomorrowMorning(): number {
  const morning = new Date()
  morning.setDate(morning.getDate() + 1)
  return morning.setHours(9, 0, 0, 0)
}

export function useConsoleView(): ConsoleView {
  const [project, setProject] = useState('')
  const [box, setBox] = useState<InboxBox>('all')
  const [boxHost, setBoxHost] = useState('')
  const [automationKind, setAutomationKind] = useState<AutomationKind>('all')
  const [talk, setTalk] = useState<Talk>(() => (readStored(TALK_KEY) === 'page' ? 'page' : 'bots'))
  const [chat, setChat] = useState<Target | null>(null)
  const [answers, setAnswers] = useState<Readonly<Record<string, string>>>({})
  const [messages, setMessages] = useState<Readonly<Record<string, readonly SentMessage[]>>>({})
  const [lookedAt] = useState(rememberedLook)
  const [seen, setSeen] = useState(rememberedReads)
  const [snoozed, setSnoozed] = useState(rememberedSnoozes)

  useEffect(() => {
    const leave = (): void => store(LOOKED_KEY, Date.now())
    window.addEventListener('pagehide', leave)
    return () => window.removeEventListener('pagehide', leave)
  }, [])

  return useMemo(
    () => ({
      project,
      setProject,
      box,
      setBox,
      boxHost,
      setBoxHost,
      automationKind,
      setAutomationKind,
      talk,
      setTalk: (next) => {
        store(TALK_KEY, next)
        setTalk(next)
      },
      chat,
      setChat,
      answers,
      noteAnswer: (key, words) => setAnswers((all) => ({ ...all, [key]: words })),
      messages,
      noteMessage: (bot, text, note) =>
        setMessages((all) => ({
          ...all,
          [targetKey(bot)]: [...(all[targetKey(bot)] ?? []), { text, note }]
        })),
      lookedAt,
      isRead: (key, at) => at <= seen.readUntil || seen.read.includes(key),
      markRead: (keys) => {
        const next =
          keys === 'all'
            ? { readUntil: Date.now(), read: [] }
            : { ...seen, read: [...new Set([...seen.read, ...keys])].slice(-200) }
        store(SEEN_KEY, next)
        setSeen(next)
      },
      isSnoozed: (key) => (snoozed[key] ?? 0) > Date.now(),
      snooze: (key) => {
        const { [key]: until, ...others } = snoozed
        const next = until === undefined ? { ...others, [key]: tomorrowMorning() } : others
        store(SNOOZED_KEY, next)
        setSnoozed(next)
      }
    }),
    [answers, automationKind, box, boxHost, chat, lookedAt, messages, project, seen, snoozed, talk]
  )
}

export const ViewContext = createContext<ConsoleView | null>(null)

export function useView(): ConsoleView {
  const view = useContext(ViewContext)
  if (view === null) {
    throw new Error('useView needs a ViewContext')
  }
  return view
}
