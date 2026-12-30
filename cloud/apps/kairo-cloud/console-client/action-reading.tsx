import type { ConsoleAction, ConsoleAnswer } from '@orca-cloud/connector-contract'
import { useCallback, useEffect, useEffectEvent, useState, type ReactNode } from 'react'
import { Problem, useAction } from './action-parts.js'
import { whyNoActions } from './console-actions.js'
import { useConsole } from './console-data.js'

export type Reading<Body> = Readonly<{
  body: Body | null
  read: () => Promise<void>
  isBusy: boolean
  problem: string | null
  /** Why nothing can be read there, or null. */
  why: string | null
}>

/** Asks a computer for something afresh when it opens, so an older copy is never acted on. */
export function useReading<Body>(
  machineId: string,
  action: ConsoleAction,
  bodyOf: (answer: ConsoleAnswer) => Body | undefined
): Reading<Body> {
  const { data } = useConsole()
  const { act, isBusy, problem } = useAction(machineId)
  const [body, setBody] = useState<Body | null>(null)
  const why = whyNoActions(data, machineId, 'pulls')
  const read = async (): Promise<void> => {
    const result = await act(action)
    const found = result.ok ? bodyOf(result.answer) : undefined
    if (found !== undefined) {
      setBody(found)
    }
  }
  const readFirst = useEffectEvent(read)
  const canRead = why === null
  useEffect(() => {
    if (canRead) {
      void readFirst()
    }
  }, [canRead])
  return { body, read, isBusy, problem, why }
}

/** What stands in a reading's place until there is one. */
export function Asking<Body>({
  reading,
  what
}: {
  reading: Reading<Body>
  what: string
}): ReactNode {
  const { body, read, isBusy, problem, why } = reading
  if (why !== null) {
    return <p className="muted note">{why}</p>
  }
  if (body !== null) {
    return <Problem>{problem}</Problem>
  }
  return (
    <>
      <p className="muted note" role="status">
        {isBusy
          ? `Reading ${what} through its computer.`
          : `Kairo reads ${what} while its computer is on.`}
      </p>
      <Problem>{problem}</Problem>
      {!isBusy && (
        <button type="button" className="button is-block" onClick={() => void read()}>
          Try again
        </button>
      )}
    </>
  )
}

/** One press on something that was read, which is read again once that changed it, or it had changed already. */
export function useStep(
  machineId: string,
  readAgain: () => void
): {
  step: (action: ConsoleAction, done: string) => Promise<void>
  isBusy: boolean
  problem: string | null
} {
  const { announce } = useConsole()
  const { act, isBusy, problem } = useAction(machineId)
  const step = useCallback(
    async (action: ConsoleAction, done: string) => {
      const result = await act(action, { done })
      if (result.ok) {
        readAgain()
      } else if (result.code === 'changed') {
        announce(result.message)
        readAgain()
      }
    },
    [act, announce, readAgain]
  )
  return { step, isBusy, problem }
}
