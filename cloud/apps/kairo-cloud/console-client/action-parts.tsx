import type { ConsoleAction } from '@orca-cloud/connector-contract'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Moment } from './cloud-parts.js'
import { awayNote, sendAction, sentState, type ActionResult } from './console-actions.js'
import { machineLabel, useConsole } from './console-data.js'
import { State } from './console-icons.js'
import { ACTION_NAMES } from './console-text.js'
import { CodeField } from './step-up-form.js'

export type Act = (
  action: ConsoleAction,
  options?: { totp?: string | undefined; done?: string }
) => Promise<ActionResult>

/** Sends actions to one computer, and keeps what went wrong with the last one. */
export function useAction(machineId: string): {
  act: Act
  isBusy: boolean
  problem: string | null
  /** Says what is wrong before anything is sent, or null to take it back. */
  complain: (problem: string | null) => void
} {
  const { viewer, data, refresh, announce } = useConsole()
  const [isBusy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  // A press whose answer got lost keeps its id, so pressing again can't do it twice.
  const lost = useRef<{ says: string; requestId: string } | null>(null)
  const name = machineLabel(data, machineId)

  const act = useCallback<Act>(
    async (action, { totp, done } = {}) => {
      const says = JSON.stringify([machineId, action])
      const requestId = lost.current?.says === says ? lost.current.requestId : crypto.randomUUID()
      setBusy(true)
      setProblem(null)
      const result = await sendAction({ machineId, requestId, action, totp }, viewer.csrfToken)
      setBusy(false)
      lost.current = !result.ok && result.code === 'network' ? { says, requestId } : null
      if (!result.ok) {
        setProblem(result.message)
      } else if (result.action.state === 'waiting') {
        announce(`This waits for ${name}.`)
      } else if (result.action.state === 'sent') {
        announce(`${name} has it, and hasn’t said yet how it went.`)
      } else if (done !== undefined) {
        announce(done)
      }
      if (!action.do.endsWith('.open')) {
        void refresh()
      }
      return result
    },
    [announce, machineId, name, refresh, viewer]
  )
  return { act, isBusy, problem, complain: setProblem }
}

export function Problem({ children }: { children: string | null }): ReactNode {
  return children === null ? null : (
    <p className="problem" role="alert">
      {children}
    </p>
  )
}

export function AwayNote({ machineId, isHeld }: { machineId: string; isHeld: boolean }): ReactNode {
  const { data } = useConsole()
  const note = awayNote(data, machineId, isHeld)
  return note === null ? null : <p className="fine-print">{note}</p>
}

/** One press that asks first: in words, or for the authenticator code where it can't be undone. */
export function AskFirst({
  label,
  question,
  yes,
  action,
  machineId,
  done,
  withCode = false,
  isWide = false,
  onDone,
  onRefused
}: {
  label: ReactNode
  question: string
  yes: string
  action: ConsoleAction
  machineId: string
  done: string
  withCode?: boolean
  isWide?: boolean
  onDone?: (result: Extract<ActionResult, { ok: true }>) => void
  onRefused?: (result: Extract<ActionResult, { ok: false }>) => void
}): ReactNode {
  const { act, isBusy, problem, complain } = useAction(machineId)
  const [isAsking, setAsking] = useState(false)
  const code = useRef<HTMLInputElement>(null)
  const confirm = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (isAsking) {
      ;(code.current ?? confirm.current)?.focus()
    }
  }, [isAsking])

  const go = async (): Promise<void> => {
    const result = await act(action, { totp: code.current?.value.trim(), done })
    if (result.ok) {
      setAsking(false)
      onDone?.(result)
    } else {
      code.current?.select()
      onRefused?.(result)
    }
  }

  if (!isAsking) {
    return (
      <button
        type="button"
        className={`button ${withCode ? 'danger-text' : ''} ${isWide ? 'is-block' : ''}`}
        onClick={() => setAsking(true)}
      >
        {label}
      </button>
    )
  }
  return (
    <form
      className={withCode ? 'step-up' : 'step-up calm'}
      aria-busy={isBusy}
      onSubmit={(event) => {
        event.preventDefault()
        if (!isBusy) {
          void go()
        }
      }}
    >
      <p>{question}</p>
      <AwayNote machineId={machineId} isHeld={false} />
      {withCode && <CodeField input={code} isWrong={problem !== null} />}
      <Problem>{problem}</Problem>
      <div className="buttons">
        <button
          ref={confirm}
          type="submit"
          className={withCode ? 'button danger' : 'button'}
          disabled={isBusy}
        >
          {isBusy ? 'One moment' : yes}
        </button>
        <button
          type="button"
          className="button plain"
          disabled={isBusy}
          onClick={() => {
            setAsking(false)
            complain(null)
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  )
}

/** What was asked of this from here and hasn't simply been done, newest first. */
export function SentLately({
  machineId,
  target,
  only = ''
}: {
  machineId: string
  target: string
  /** Just what was asked about one kind of thing, for work that has several. */
  only?: string
}): ReactNode {
  const { data } = useConsole()
  const sent = (data.actions.body?.actions ?? [])
    .filter(
      (action) =>
        action.machineId === machineId && action.target === target && action.do.startsWith(only)
    )
    .slice(0, 3)
  if (sent.length === 0) {
    return null
  }
  return (
    <section>
      <h3>{only === '' ? 'Sent from here' : 'Sent from here for this work'}</h3>
      <ul className="rules">
        {sent.map((action) => {
          const { tone, word, why } = sentState(action)
          return (
            <li key={action.id}>
              <strong>{ACTION_NAMES[action.do]}</strong>
              <State tone={tone}>{word}</State>
              <small>
                <Moment at={action.settledAt ?? action.createdAt} />
                {why === undefined ? '' : `. ${why}`}
              </small>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
