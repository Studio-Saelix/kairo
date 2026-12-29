import type { ReactNode } from 'react'
import { useConsole } from './console-data.js'
import { Icon } from './console-icons.js'
import type { Page } from './console-routes.js'
import { MOD_KEY } from './console-text.js'
import { useView, type Talk } from './console-view.js'
import { ChatPanel } from './chat-panel.js'
import { DetailsPanel } from './details-panel.js'
import { InsightPanel } from './insight-panel.js'
import { botsOf } from './work-data.js'
import { questionsOf } from './work-story.js'

const TABS: readonly { key: Talk; label: string }[] = [
  { key: 'page', label: 'Page insight' },
  { key: 'bots', label: 'Bots' }
]

/** The right side: who you talk to, or the details of one thing in its place. */
export function SidePanel({
  page,
  open,
  onFold
}: {
  page: Page
  open: boolean
  onFold: () => void
}): ReactNode {
  const { data, selection, select } = useConsole()
  const { talk, setTalk, chat, isSnoozed } = useView()
  const chatBot =
    botsOf(data).find((bot) => bot.machineId === chat?.machineId && bot.id === chat.id) ??
    botsOf(data)[0]
  const waiting = questionsOf(data).filter(
    (entry) => !isSnoozed(`${entry.machineId}/${entry.id}`)
  ).length
  const isTalk = selection === null
  return (
    <aside
      className="side"
      aria-label={!isTalk ? 'Details' : talk === 'page' ? 'Page insight' : 'Bot chats'}
      inert={!open}
    >
      <div className={isTalk && talk === 'page' ? 'side-inner pane on-page' : 'side-inner pane'}>
        <div className="side-head">
          {isTalk ? (
            <div className="side-tabs" role="tablist" aria-label="Who you talk to">
              {TABS.map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={talk === key}
                  onClick={() => setTalk(key)}
                >
                  <span>{label}</span>
                  {key === 'bots' && waiting > 0 && (
                    <b>
                      <span aria-hidden="true">{waiting}</span>
                      <span className="visually-hidden">, {waiting} to decide</span>
                    </b>
                  )}
                </button>
              ))}
            </div>
          ) : (
            <button type="button" className="link" onClick={() => select(null)}>
              Back to {talk === 'page' ? 'Page insight' : (chatBot?.name ?? 'your bots')}
            </button>
          )}
          <button
            type="button"
            className="icon-button"
            aria-label="Fold this side"
            title={`Fold, ${MOD_KEY} J`}
            onClick={onFold}
          >
            <Icon name="close" />
          </button>
        </div>
        {selection !== null ? (
          <DetailsPanel selection={selection} />
        ) : talk === 'page' ? (
          <InsightPanel page={page} />
        ) : (
          <ChatPanel target={chat} isOpen={open} />
        )}
      </div>
    </aside>
  )
}
