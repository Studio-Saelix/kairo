import { useState, type ReactNode } from 'react'
import { Problem } from './action-parts.js'
import { useConsole, type WorkEntry } from './console-data.js'
import { targetPath } from './console-routes.js'
import { formatSpan } from './console-text.js'
import { useView } from './console-view.js'
import {
  AnswerTrack,
  ConfirmAnswer,
  HeldNote,
  choicesOf,
  questionKey,
  questionTitle,
  sentAnswer,
  useAnswering
} from './question-answers.js'
import { sinceChange } from './work-story.js'

/** Its question, above the message box: numbered, so each answer is one press. */
export function AskCard({ entry }: { entry: WorkEntry }): ReactNode {
  const { data, go } = useConsole()
  const { answers } = useView()
  const answering = useAnswering(entry)
  const words = answers[questionKey(entry)]
  const { question } = entry
  const choices = choicesOf(entry)
  if (words !== undefined || sentAnswer(data, entry) !== undefined) {
    return <AnswerTrack entry={entry} words={words} />
  }
  return (
    <section className="ask-card" aria-label={entry.title}>
      <header>
        <span className="needs-you">Needs you</span>
        <small>{formatSpan(sinceChange(entry))} ago</small>
        <button
          type="button"
          className="link"
          onClick={() =>
            go(targetPath('/admin/inbox', { machineId: entry.machineId, id: entry.id }))
          }
        >
          Details
        </button>
      </header>
      <strong className="ask-title">{questionTitle(entry)}</strong>
      {answering.picked !== null ? (
        <ConfirmAnswer answering={answering} />
      ) : (
        answering.why === null && (
          <>
            <HeldNote entry={entry} />
            {choices.map((choice, index) => (
              <button
                key={choice.index}
                type="button"
                className={choice.isFirst ? 'answer-option primary' : 'answer-option'}
                disabled={answering.isBusy}
                onClick={() => answering.pick(choice)}
              >
                <kbd aria-hidden="true">{index + 1}</kbd>
                <span>
                  <strong>{choice.label}</strong>
                </span>
              </button>
            ))}
            {(question?.parts.length ?? 0) < 2 && (
              <OwnOption number={choices.length + 1} onSend={answering.write} />
            )}
            <Problem>{answering.problem}</Problem>
          </>
        )
      )}
      {answering.why !== null && <small className="ask-final">{answering.why}</small>}
    </section>
  )
}

function OwnOption({
  number,
  onSend
}: {
  number: number
  onSend: (words: string) => void
}): ReactNode {
  const [words, setWords] = useState('')
  return (
    <form
      className="answer-option own-answer"
      onSubmit={(event) => {
        event.preventDefault()
        if (words.trim() !== '') {
          onSend(words.trim())
        }
      }}
    >
      <kbd aria-hidden="true">{number}</kbd>
      <input
        type="text"
        aria-label="Your own answer"
        placeholder="Something else"
        maxLength={8000}
        value={words}
        onChange={(event) => setWords(event.target.value)}
      />
      {words.trim() !== '' && (
        <button type="submit" className="button primary">
          Send
        </button>
      )}
    </form>
  )
}
