import { useRef, type FormEvent, type ReactNode } from 'react'
import { AwayNote, Problem, SentLately, useAction } from './action-parts.js'
import { whyNoActions } from './console-actions.js'
import { useConsole, type WorkEntry } from './console-data.js'
import { CodeField } from './step-up-form.js'
import { ownerLabel } from './work-data.js'

type Question = NonNullable<WorkEntry['question']>
type Part = Question['parts'][number]

const itemIdOf = (entry: WorkEntry): string => entry.id.replace(/^item:/, '')

function Options({ part, name }: { part: Part; name: string }): ReactNode {
  return (
    <div className="options">
      {part.options.map((option, index) => (
        <label key={option}>
          <input type={part.multi ? 'checkbox' : 'radio'} name={name} value={index} />
          <span>
            {option}
            {index === part.recommended && <small>Suggested</small>}
          </span>
        </label>
      ))}
    </div>
  )
}

/** The question as it stands, for a computer that takes no answer from here. */
function QuestionOnly({ question }: { question: Question }): ReactNode {
  return (
    <>
      {question.parts.map((part) => (
        <div key={part.prompt}>
          <p>{part.prompt}</p>
          <ul>
            {part.options.map((option, index) => (
              <li key={option}>
                {option}
                {index === part.recommended && <small>Suggested</small>}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </>
  )
}

export function QuestionForm({
  entry,
  question,
  heading
}: {
  entry: WorkEntry
  question: Question
  heading?: string
}): ReactNode {
  const { data } = useConsole()
  const { act, isBusy, problem, complain } = useAction(entry.machineId)
  const code = useRef<HTMLInputElement>(null)
  const { id: questionId, parts, text } = question
  const why = whyNoActions(data, entry.machineId)
  const itemId = itemIdOf(entry)
  const isOpen = entry.kind === 'item' && questionId !== undefined && why === null
  // Held by an answer on its way, so nobody answers twice while the bot takes it.
  const isAnswered = data.actions.body?.actions.some(
    (action) =>
      action.do === 'question.answer' &&
      action.target === itemId &&
      action.machineId === entry.machineId &&
      (action.state === 'waiting' || action.state === 'sent')
  )

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (isBusy || questionId === undefined) {
      return
    }
    const form = new FormData(event.currentTarget)
    const answers = (parts.length > 0 ? parts : [null]).map((part, index) => {
      const words = String(form.get(`words-${index}`) ?? '').trim()
      const picked = form.getAll(`pick-${index}`).map(Number)
      // Where only one answer counts, their own words are it.
      return words === '' ? { options: picked } : { options: part?.multi ? picked : [], text: words }
    })
    if (answers.some((answer) => answer.options.length === 0 && !('text' in answer))) {
      complain(parts.length > 1 ? 'Answer each question first.' : 'Pick an answer, or write one.')
      return
    }
    const result = await act(
      { do: 'question.answer', itemId, questionId, answers },
      { totp: code.current?.value.trim(), done: `${ownerLabel(data, entry)} has your answer.` }
    )
    if (!result.ok) {
      code.current?.select()
    }
  }

  return (
    <section className="question">
      {heading !== undefined && <h3>{heading}</h3>}
      {text !== '' && <p>{text}</p>}
      {isAnswered ? (
        <p className="fine-print">Your answer is on its way.</p>
      ) : isOpen ? (
        <form onSubmit={(event) => void submit(event)} aria-busy={isBusy}>
          {(parts.length > 0 ? parts : [null]).map((part, index) => (
            <fieldset key={part?.prompt ?? 'answer'}>
              <legend className={part === null ? 'visually-hidden' : undefined}>{part?.prompt ?? 'Your answer'}</legend>
              {part !== null && part.options.length > 0 && <Options part={part} name={`pick-${index}`} />}
              <label className="field">
                {part !== null && part.options.length > 0 ? 'Or in your own words' : 'Your answer'}
                <textarea name={`words-${index}`} rows={2} maxLength={8000} />
              </label>
            </fieldset>
          ))}
          {question.undoable !== true && (
            <>
              <CodeField input={code} isWrong={problem !== null} />
              <p className="fine-print">
                The bot didn’t say that this can be undone, so it takes your authenticator code.
              </p>
            </>
          )}
          <AwayNote machineId={entry.machineId} isHeld />
          <Problem>{problem}</Problem>
          <div className="buttons">
            <button type="submit" className="button" disabled={isBusy}>
              {isBusy ? 'One moment' : 'Send the answer'}
            </button>
          </div>
        </form>
      ) : (
        <>
          <QuestionOnly question={question} />
          <p className="fine-print">Answer it in Kairo, on the desktop or your phone. {why}</p>
        </>
      )}
    </section>
  )
}

export function QuestionHistory({ entry }: { entry: WorkEntry }): ReactNode {
  return <SentLately machineId={entry.machineId} target={itemIdOf(entry)} />
}
