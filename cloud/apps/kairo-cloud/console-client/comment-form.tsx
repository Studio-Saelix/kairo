import type { ConsoleAction } from '@orca-cloud/connector-contract'
import { useState, type FormEvent, type ReactNode } from 'react'
import { Problem, useAction } from './action-parts.js'

/** A comment, written as the person this computer is signed in as. */
export function CommentForm({
  machineId,
  place,
  commentOf
}: {
  machineId: string
  place: string
  commentOf: (text: string) => ConsoleAction
}): ReactNode {
  const { act, isBusy, problem } = useAction(machineId)
  const [text, setText] = useState('')
  const send = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (isBusy || text.trim() === '') {
      return
    }
    const result = await act(commentOf(text), { done: `Your comment is on ${place}.` })
    if (result.ok) {
      setText('')
    }
  }
  return (
    <form className="ask" onSubmit={(event) => void send(event)} aria-busy={isBusy}>
      <label className="field">
        Comment
        <textarea
          value={text}
          rows={3}
          maxLength={8_000}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <Problem>{problem}</Problem>
      {text.trim() !== '' && (
        <div className="buttons">
          <button type="submit" className="button" disabled={isBusy}>
            {isBusy ? 'One moment' : `Comment as this computer’s ${place} account`}
          </button>
        </div>
      )}
    </form>
  )
}
