import type { ConsoleChatFiles } from '@orca-cloud/connector-contract'
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Problem, useAction } from './action-parts.js'
import { activityRows, type ActivityRow } from './chat-story.js'
import type { OpenChat } from './console-chats.js'
import { Icon } from './console-icons.js'
import { count, formatClock } from './console-text.js'
import { CodeField } from './step-up-form.js'

const LANE_PX = 13
const MOST_FILES = 8
const laneX = (lane: number): number => 7 + lane * LANE_PX

type Path = Readonly<{ d: string; isAside: boolean }>

/** The line of the bot, and those of its workers leaving it and coming back. */
function pathsOf(rows: readonly ActivityRow[], ys: readonly number[]): Path[] {
  const paths: Path[] = []
  const open = new Map<number, number>()
  let previous = -1
  rows.forEach(({ lane, joins, isAside }, index) => {
    const y = ys[index]
    if (y === undefined) {
      return
    }
    if (lane === 0) {
      if (previous >= 0) {
        paths.push({ d: `M${laneX(0)} ${ys[previous]}V${y}`, isAside })
      }
      for (const joined of joins) {
        const from = open.get(joined)
        if (from !== undefined) {
          const x = laneX(joined)
          paths.push({
            d: `M${x} ${ys[from]}V${y - 16}C${x} ${y - 5} ${laneX(0)} ${y - 9} ${laneX(0)} ${y}`,
            isAside
          })
          open.delete(joined)
        }
      }
      previous = index
      return
    }
    const x = laneX(lane)
    const from = open.get(lane)
    const start = ys[previous]
    if (from !== undefined && rows[from]?.isAside === isAside) {
      paths.push({ d: `M${x} ${ys[from]}V${y}`, isAside })
    } else if (start !== undefined) {
      const root = laneX(0)
      paths.push({
        d: `M${root} ${start}C${root} ${start + 12} ${x} ${start + 6} ${x} ${start + 20}V${y}`,
        isAside
      })
    }
    open.set(lane, index)
  })
  return paths
}

/** Asks before it goes back, and says what stays and what doesn't. */
function GoBack({
  row,
  after,
  chat,
  botId,
  machineId,
  machine,
  onClose
}: {
  row: ActivityRow & { backTo: string }
  after: number
  chat: OpenChat
  botId: string
  machineId: string
  machine: string
  onClose: () => void
}): ReactNode {
  const { act, isBusy, problem } = useAction(machineId)
  const [files, setFiles] = useState<ConsoleChatFiles | null>(null)
  const code = useRef<HTMLInputElement>(null)
  const { chatId = null, epoch = null } = chat.state ?? {}
  if (chatId === null || epoch === null) {
    return null
  }
  const at = { botId, chatId, itemId: row.backTo } as const
  const list = async (): Promise<void> => {
    const result = await act({ do: 'chatfiles.open', ...at })
    if (result.answer.files) {
      setFiles(result.answer.files)
    }
  }
  const go = async (): Promise<void> => {
    const isWithFiles = files !== null && files.total > 0
    chat.setAside(row.backTo)
    const result = await act(
      { do: 'chat.back', ...at, epoch, ...(isWithFiles ? { files: files.version } : {}) },
      { totp: code.current?.value.trim(), done: 'The chat went back.' }
    )
    if (result.ok) {
      onClose()
    } else if (result.answer.files) {
      setFiles(result.answer.files)
    }
  }
  return (
    <form
      className="go-back"
      aria-busy={isBusy}
      onSubmit={(event) => {
        event.preventDefault()
        if (!isBusy) {
          void go()
        }
      }}
    >
      <p>
        Go back to here?{' '}
        {after === 1 ? 'The step after it stays' : `The ${after} steps after it stay`} in this list,
        set aside, until you close the page.{' '}
        {files === null && `Files on ${machine} stay as they are.`}
      </p>
      {files !== null && files.total === 0 && (
        <p>No files changed since then, so they stay as they are.</p>
      )}
      {files !== null && files.total > 0 && (
        <>
          <p>
            {count(files.total, 'file')} on {machine} {files.total === 1 ? 'goes' : 'go'} back too:
          </p>
          <ul>
            {files.files.slice(0, MOST_FILES).map(({ path, change }) => (
              <li key={path}>
                <span title={path}>{path}</span>
                <small>{change === 'remove' ? 'Removed' : 'Restored'}</small>
              </li>
            ))}
          </ul>
          {files.total > MOST_FILES && <p>And {files.total - MOST_FILES} more.</p>}
          <CodeField input={code} isWrong={problem !== null} />
        </>
      )}
      <Problem>{problem}</Problem>
      <div className="buttons">
        <button type="submit" className="button primary" disabled={isBusy}>
          {isBusy ? 'One moment' : 'Go back'}
        </button>
        <button type="button" className="button plain" disabled={isBusy} onClick={onClose}>
          Keep going
        </button>
        {files === null && (
          <button type="button" className="link" disabled={isBusy} onClick={() => void list()}>
            Files too
          </button>
        )}
      </div>
    </form>
  )
}

/** Everything the bot did, read like a story. */
export function ChatActivity({
  chat,
  name,
  botId,
  machineId,
  machine,
  isHeard,
  heardAt,
  canGoBack,
  children
}: {
  chat: OpenChat
  name: string
  botId: string
  machineId: string
  machine: string
  isHeard: boolean
  heardAt: string
  canGoBack: boolean
  children: ReactNode
}): ReactNode {
  const rows = activityRows(chat.items, chat.aside, chat.state?.workers ?? [])
  const list = useRef<HTMLOListElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const [ys, setYs] = useState<readonly number[]>([])
  const [asked, setAsked] = useState<string | null>(null)
  const newest = rows.at(-1)?.id

  useLayoutEffect(() => {
    const element = list.current
    if (!element) {
      return
    }
    const measure = (): void => {
      const next = [...element.querySelectorAll<HTMLElement>(':scope > li')].map(
        (item) =>
          item.offsetTop + (item.querySelector<HTMLElement>('.activity-line')?.offsetTop ?? 0) + 11
      )
      setYs((now) => (now.join() === next.join() ? now : next))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [asked, chat.items, chat.aside])
  useLayoutEffect(() => {
    if (box.current) {
      box.current.scrollTop = box.current.scrollHeight
    }
  }, [newest])

  if (rows.length === 0) {
    return (
      <div className="messages">
        <p className="muted">{chat.status === 'live' ? 'Nothing happened here yet.' : null}</p>
        {children}
      </div>
    )
  }
  const running = rows.filter((row) => row.isRunning).length
  const rail = laneX(Math.max(0, ...rows.map(({ lane }) => lane)))
  const railStyle: CSSProperties & Record<'--rail', string> = { '--rail': `${rail + 14}px` }
  return (
    <div className="messages activity" ref={box}>
      <p className="activity-head">
        <strong>{count(rows.filter(({ isAside }) => !isAside).length, 'step')}</strong>
        <span>
          {!isHeard ? heardAt : running > 0 ? `${running} running` : 'Nothing is running'}
        </span>
      </p>
      {chat.state?.hasOlder && <p className="chat-note">Older steps are in Kairo.</p>}
      <ol className="activity-log" ref={list} style={railStyle}>
        <svg width={rail + 8} height={(ys.at(-1) ?? 0) + 12} aria-hidden="true">
          {pathsOf(rows, ys).map(({ d, isAside }, index) => (
            <path key={index} d={d} className={isAside ? 'aside' : ''} />
          ))}
          {rows.map(({ id, lane, isAside, isRunning, tone }, index) =>
            ys[index] === undefined ? null : (
              <circle
                key={id}
                cx={laneX(lane)}
                cy={ys[index]}
                r={isRunning ? 4.5 : 3.5}
                className={isAside ? 'aside' : isRunning ? (isHeard ? 'running' : 'unheard') : tone}
              />
            )
          )}
        </svg>
        {rows.map((row, index) => {
          const after = rows.slice(index + 1).filter(({ isAside }) => !isAside).length
          const { id, backTo } = row
          return (
            <li
              key={id}
              className={[row.isAside && 'aside', row.isRunning && isHeard && 'running']
                .filter(Boolean)
                .join(' ')}
            >
              {row.heading !== undefined && <h3>{row.heading}</h3>}
              <div className="activity-line">
                <p>
                  <strong>{row.who ?? name}</strong>{' '}
                  {!isHeard ? row.words.replace(/^is /, 'was ') : row.words}
                  {row.chip !== undefined && (
                    <>
                      {' '}
                      <span className="chip">{row.chip}</span>
                    </>
                  )}
                  {row.more !== undefined && (
                    <small className={row.tone === 'bad' ? 'bad-text' : ''}> {row.more}</small>
                  )}
                </p>
                <time dateTime={new Date(row.at).toISOString()}>{formatClock(row.at)}</time>
              </div>
              {backTo !== undefined &&
                !row.isAside &&
                isHeard &&
                canGoBack &&
                (asked === id ? (
                  <GoBack
                    row={{ ...row, backTo }}
                    after={after}
                    chat={chat}
                    botId={botId}
                    machineId={machineId}
                    machine={machine}
                    onClose={() => setAsked(null)}
                  />
                ) : (
                  <button type="button" className="back-here" onClick={() => setAsked(id)}>
                    <Icon name="back" size={13} />
                    Go back to here
                  </button>
                ))}
            </li>
          )
        })}
      </ol>
      {children}
    </div>
  )
}
