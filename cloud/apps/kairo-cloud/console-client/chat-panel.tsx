import { useState, type ReactNode } from 'react'
import { SentLately } from './action-parts.js'
import { ChatActivity } from './chat-activity.js'
import { AskCard } from './chat-ask-card.js'
import { ChatQueue, Composer } from './chat-composer.js'
import { ChatCrew } from './chat-crew.js'
import { doingNow, shapeOf } from './chat-story.js'
import { ChatThread } from './chat-thread.js'
import { whyNoActions } from './console-actions.js'
import { useOpenChat, type OpenChat } from './console-chats.js'
import { machineLabel, useConsole, type ConsoleData } from './console-data.js'
import { Glyph } from './console-icons.js'
import type { Target } from './console-routes.js'
import { agentName, formatClock, formatDay } from './console-text.js'
import { targetKey, useView } from './console-view.js'
import { Orb } from './pictures.js'
import { questionKey } from './question-answers.js'
import { botsOf, hostWord, openWorkOf, type BotView } from './work-data.js'
import { leadState, topOf } from './work-story.js'

type View = 'chat' | 'activity' | 'crew'
const VIEWS: readonly { key: View; label: string }[] = [
  { key: 'chat', label: 'Chat' },
  { key: 'activity', label: 'Activity' },
  { key: 'crew', label: 'Crew' }
]
const OLDER = 'older:'

function BotHead({
  view,
  chat,
  olderId,
  setOlderId
}: {
  view: BotView
  chat: OpenChat
  olderId: string | null
  setOlderId: (chatId: string | null) => void
}): ReactNode {
  const { data, openChat } = useConsole()
  const { machineId, id, tone, word, bot } = view
  const { isFresh, reportedAt } = hostWord(data, machineId)
  const now = openWorkOf(data, machineId, id)[0]
  const older = (chat.state?.chats ?? []).filter(({ home }) => !home)
  const shownOlder = older.find((entry) => entry.id === olderId)
  const isWorking = chat.status === 'live' && chat.state?.turn != null
  const doing = chat.status === 'live' ? doingNow(chat) : null
  return (
    <div className="chat-who">
      <Orb tone={isWorking ? 'working' : tone} size={64} shape={shapeOf(chat.items)} />
      <span>
        <select
          aria-label="Chat with"
          value={olderId === null ? targetKey(view) : `${OLDER}${olderId}`}
          onChange={({ target: { value } }) => {
            if (value.startsWith(OLDER)) {
              setOlderId(value.slice(OLDER.length))
              return
            }
            setOlderId(null)
            const next = botsOf(data).find((other) => targetKey(other) === value)
            if (next !== undefined) {
              openChat(next)
            }
          }}
        >
          <optgroup label="Bots">
            {botsOf(data).map((other) => (
              <option key={targetKey(other)} value={targetKey(other)}>
                {other.name}
              </option>
            ))}
          </optgroup>
          {(older.length > 0 || olderId !== null) && (
            <optgroup label={`Other chats of ${view.name}`}>
              {older.map((entry) => (
                <option key={entry.id} value={`${OLDER}${entry.id}`}>
                  {entry.title ?? `Chat of ${formatDay(entry.at)}`}
                </option>
              ))}
              {olderId !== null && shownOlder === undefined && (
                <option value={`${OLDER}${olderId}`}>One moment</option>
              )}
            </optgroup>
          )}
        </select>
        <span className={isWorking ? 'doing shimmer' : 'doing'}>
          {olderId === null ? (doing ?? now?.title ?? word) : view.name}
        </span>
        <small>
          {shownOlder !== undefined && `${formatDay(shownOlder.at)}, `}
          {bot === undefined ? 'An agent' : agentName(bot.agent)} on {machineLabel(data, machineId)}
          {!isFresh && reportedAt !== null && `, last heard ${formatClock(Date.parse(reportedAt))}`}
        </small>
      </span>
    </div>
  )
}

/** Why this chat isn't here, or what to know about the one that is. */
function noteOn(data: ConsoleData, chat: OpenChat, { machineId, name }: BotView): string | null {
  const machine = machineLabel(data, machineId)
  const { status, items, state } = chat
  switch (status) {
    case 'asking':
      return items.length > 0 ? null : `Asking ${machine} for this chat.`
    case 'live':
      return items.length > 0 || state?.hasOlder
        ? null
        : `Nothing was said here yet. Write to ${name} below.`
    case 'away':
      return items.length > 0
        ? `${machine} is away. This is what it said last.`
        : `${machine} is away, and its chats stay on it. They show up here once it’s back.`
    case 'too_old':
      return `${machine} needs a newer Kairo before its chats can show up here.`
    case 'switched_off':
      return `Its chats stay on ${machine} until changes from here are allowed there.`
    case 'gone':
      return `This chat is no longer on ${machine}.`
  }
}

export function ChatPanel({
  target,
  isOpen
}: {
  target: Target | null
  isOpen: boolean
}): ReactNode {
  const { data } = useConsole()
  const bots = botsOf(data)
  const view =
    bots.find((bot) => target !== null && targetKey(bot) === targetKey(target)) ?? bots[0]
  return view === undefined ? (
    <div className="messages">
      <p className="muted">Your bots show up here once a computer has connected.</p>
    </div>
  ) : (
    <BotChat key={targetKey(view)} view={view} isOpen={isOpen} />
  )
}

function BotChat({ view, isOpen }: { view: BotView; isOpen: boolean }): ReactNode {
  const { data, select } = useConsole()
  const { messages } = useView()
  const { machineId, id, name } = view
  const [shown, setShown] = useState<View>('chat')
  const [olderId, setOlderId] = useState<string | null>(null)
  const canShow = whyNoActions(data, machineId) === null
  const chat = useOpenChat(view, olderId, { isOpen, canShow })
  const isHeard = chat.status === 'live'
  const { reportedAt } = hostWord(data, machineId)
  const work = openWorkOf(data, machineId, id)
  const asking = work.find((entry) => entry.state === 'needs_you')
  const first = work[0]
  const top = first === undefined ? undefined : topOf(data, first)
  const said = noteOn(data, chat, view)
  const note = said !== null && <p className="muted">{said}</p>
  // What was written here shows at once, until it comes back as part of the chat.
  const known = new Set([
    ...chat.items.flatMap((item) => (item.kind === 'said' && item.by === 'you' ? [item.text] : [])),
    ...(chat.state?.queued.map(({ text }) => text) ?? [])
  ])
  const sent =
    olderId === null ? (messages[targetKey(view)] ?? []).filter(({ text }) => !known.has(text)) : []
  return (
    <>
      <BotHead view={view} chat={chat} olderId={olderId} setOlderId={setOlderId} />
      <div className="chat-tabs">
        <span className="chat-views" role="tablist" aria-label="View">
          {VIEWS.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={shown === key}
              onClick={() => setShown(key)}
            >
              {label}
            </button>
          ))}
        </span>
        {top !== undefined && (
          <button
            type="button"
            className="chat-work"
            title={top.title}
            onClick={() => select({ kind: 'work', machineId, id: top.id })}
          >
            <Glyph tone={leadState(data, top).tone} size={12} />
            <span>{top.title}</span>
          </button>
        )}
      </div>
      {shown === 'crew' ? (
        <ChatCrew view={view} now={first} chat={chat} isHeard={isHeard} />
      ) : shown === 'activity' ? (
        <ChatActivity
          key={`activity/${olderId}`}
          chat={chat}
          name={name}
          botId={id}
          machineId={machineId}
          machine={machineLabel(data, machineId)}
          isHeard={isHeard}
          heardAt={
            reportedAt === null
              ? 'Not heard yet'
              : `Last heard ${formatClock(Date.parse(reportedAt))}`
          }
          canGoBack={canShow && chat.state?.goesBack === true}
        >
          {note}
          <SentLately machineId={machineId} target={id} />
        </ChatActivity>
      ) : (
        <ChatThread
          key={`thread/${olderId}`}
          chat={chat}
          bot={view}
          name={name}
          isHeard={isHeard}
          note={note}
          after={sent.map((message, index) => (
            <div key={index} className="message mine">
              <span className="message-text">{message.text}</span>
              <small>{message.note}</small>
            </div>
          ))}
        />
      )}
      {asking !== undefined && <AskCard key={questionKey(asking)} entry={asking} />}
      <ChatQueue view={view} chat={chat} />
      <Composer
        key={`write/${olderId}`}
        view={view}
        chat={chat}
        olderId={olderId}
        onSent={() => setShown('chat')}
      />
    </>
  )
}
