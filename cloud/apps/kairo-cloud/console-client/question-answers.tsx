import type { ConsoleAction } from '@orca-cloud/connector-contract'
import { useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react'
import { Problem, useAction } from './action-parts.js'
import { sentState, whyNoActions, type SentAction } from './console-actions.js'
import {
  hostState,
  machineLabel,
  useConsole,
  type ConsoleData,
  type WorkEntry
} from './console-data.js'
import { Glyph, State } from './console-icons.js'
import { formatClock } from './console-text.js'
import { useView } from './console-view.js'
import { QuestionForm } from './question-form.js'
import { CodeField } from './step-up-form.js'
import { hostWord, itemIdOf, ownerLabel } from './work-data.js'

type Answer = Extract<ConsoleAction, { do: 'question.answer' }>['answers'][number]
type Choice = Readonly<{ label: string; index: number; isFirst: boolean }>

const MOST_BUTTONS = 3
const STEPS = ['Sending', 'On the host', 'Read by the bot', 'Carried out']

export const questionKey = (entry: WorkEntry): string =>
  `${entry.machineId}/${entry.id}/${entry.question?.id ?? ''}`

/** The one thing it asks, or the work's own title where it asks several things or none. */
export function questionTitle({ question, title }: WorkEntry): string {
  const [part, second] = question?.parts ?? []
  return part === undefined || second !== undefined ? title : part.prompt
}

/** Why it asks, or nothing where the bot only wants someone to look. */
export const questionText = ({ question }: WorkEntry): string => question?.text ?? ''

/** What to answer, in one line: the bot's one question, or what several have in common. */
export const leadQuestion = (entry: WorkEntry): string =>
  entry.question?.parts.length === 1 ? questionTitle(entry) : questionText(entry) || entry.title

/** The answers that fit on buttons, the suggested one first. None where it takes more than one press. */
export function choicesOf({ question }: WorkEntry): Choice[] {
  const [part, second] = question?.parts ?? []
  if (
    part === undefined ||
    second !== undefined ||
    part.multi ||
    part.options.length > MOST_BUTTONS
  ) {
    return []
  }
  const first = part.recommended ?? 0
  return part.options
    .map((label, index) => ({ label, index, isFirst: index === first }))
    .toSorted((a, b) => Number(b.isFirst) - Number(a.isFirst))
}

/** The last answer sent to it from here that the bot may still act on. */
export function sentAnswer(data: ConsoleData, entry: WorkEntry): SentAction | undefined {
  return data.actions.body?.actions.find(
    (action) =>
      action.do === 'question.answer' &&
      action.machineId === entry.machineId &&
      action.target === itemIdOf(entry) &&
      (action.state === 'waiting' || action.state === 'sent')
  )
}

type Answering = Readonly<{
  /** Why it can't be answered from here, or null where it can. */
  why: string | null
  /** The answer that waits for the code, since the bot didn't say that it can be undone. */
  picked: string | null
  isBusy: boolean
  problem: string | null
  pick: (choice: Choice) => void
  write: (words: string) => void
  confirm: (event: FormEvent) => void
  cancel: () => void
  code: RefObject<HTMLInputElement | null>
}>

export function useAnswering(entry: WorkEntry): Answering {
  const { data } = useConsole()
  const { noteAnswer } = useView()
  const { act, isBusy, problem, complain } = useAction(entry.machineId)
  const [picked, setPicked] = useState<{ words: string; answer: Answer } | null>(null)
  const code = useRef<HTMLInputElement>(null)
  const { question } = entry
  const why = !question
    ? 'It wants you to look. Open it in Kairo.'
    : entry.kind !== 'item' || question.id === undefined
      ? 'Answer it in Kairo, on the desktop or your phone.'
      : whyNoActions(data, entry.machineId)

  const send = async (words: string, answer: Answer): Promise<void> => {
    if (isBusy || question?.id === undefined) {
      return
    }
    const result = await act(
      {
        do: 'question.answer',
        itemId: itemIdOf(entry),
        questionId: question.id,
        answers: [answer]
      },
      { totp: code.current?.value.trim(), done: `${ownerLabel(data, entry)} has your answer.` }
    )
    if (result.ok) {
      noteAnswer(questionKey(entry), words)
      setPicked(null)
    } else {
      code.current?.select()
    }
  }
  const choose = (words: string, answer: Answer): void => {
    if (question?.undoable === true) {
      void send(words, answer)
    } else {
      setPicked({ words, answer })
    }
  }
  return {
    why,
    picked: picked?.words ?? null,
    isBusy,
    problem,
    pick: ({ label, index }) => choose(label, { options: [index] }),
    write: (words) => choose(words, { options: [], text: words }),
    confirm: (event) => {
      event.preventDefault()
      if (picked !== null) {
        void send(picked.words, picked.answer)
      }
    },
    cancel: () => {
      setPicked(null)
      complain(null)
    },
    code
  }
}

export function ConfirmAnswer({ answering }: { answering: Answering }): ReactNode {
  const { picked, code, problem, isBusy, confirm, cancel } = answering
  return (
    <form className="step-up calm" onSubmit={confirm} aria-busy={isBusy}>
      <p>The bot didn’t say that “{picked}” can be undone, so it takes your authenticator code.</p>
      <CodeField input={code} isWrong={problem !== null} />
      <Problem>{problem}</Problem>
      <div className="buttons">
        <button type="submit" className="button primary" disabled={isBusy}>
          {isBusy ? 'One moment' : `Send “${picked}”`}
        </button>
        <button type="button" className="button plain" disabled={isBusy} onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  )
}

export function HeldNote({ entry }: { entry: WorkEntry }): ReactNode {
  const { data } = useConsole()
  const host = data.hosts.body?.hosts.find((one) => one.machineId === entry.machineId)
  return host === undefined || hostState(host) === 'online' ? null : (
    <p className="away-note">
      <Glyph tone="away" />
      {machineLabel(data, entry.machineId)} can’t be reached. Your answer is sent when it is back.
    </p>
  )
}

/** Your own words, for a question whose answers don't fit you. */
function OwnAnswer({ answering }: { answering: Answering }): ReactNode {
  return (
    <form
      className="own-words"
      onSubmit={(event) => {
        event.preventDefault()
        const words = String(new FormData(event.currentTarget).get('words') ?? '').trim()
        if (words !== '') {
          answering.write(words)
        }
      }}
    >
      <input
        name="words"
        type="text"
        aria-label="Your own answer"
        placeholder="Or write your own answer"
        maxLength={8000}
      />
      <button type="submit" className="button" disabled={answering.isBusy}>
        Send
      </button>
    </form>
  )
}

/** The answers as buttons, or the whole form where a question has more to it than one press. */
export function Answers({
  entry,
  onDetails
}: {
  entry: WorkEntry
  /** Set where only the buttons fit: it leads to the rest. */
  onDetails?: () => void
}): ReactNode {
  const answering = useAnswering(entry)
  const { question } = entry
  const choices = choicesOf(entry)
  const details = onDetails && (
    <button type="button" className="link" onClick={onDetails}>
      Details
    </button>
  )
  if (answering.why !== null) {
    return details ? (
      <div className="buttons">{details}</div>
    ) : (
      <p className="muted note">{answering.why}</p>
    )
  }
  if (!question) {
    return null
  }
  if (choices.length === 0 && question.parts.length > 0) {
    return details ? (
      <div className="buttons">{details}</div>
    ) : (
      <QuestionForm entry={entry} question={question} />
    )
  }
  if (answering.picked !== null) {
    return <ConfirmAnswer answering={answering} />
  }
  return (
    <div className="answer">
      <HeldNote entry={entry} />
      {(choices.length > 0 || details) && (
        <div className="buttons">
          {choices.map((choice) => (
            <button
              key={choice.index}
              type="button"
              className={choice.isFirst ? 'button primary' : 'button'}
              disabled={answering.isBusy}
              onClick={() => answering.pick(choice)}
            >
              {choice.label}
            </button>
          ))}
          {details}
        </div>
      )}
      {!details && <OwnAnswer answering={answering} />}
      <Problem>{answering.problem}</Problem>
    </div>
  )
}

// How far an answer got. It never claims more than the computer has said.
export function AnswerTrack({
  entry,
  words
}: {
  entry: WorkEntry
  words: string | undefined
}): ReactNode {
  const { data } = useConsole()
  const action = data.actions.body?.actions.find(
    (one) =>
      one.do === 'question.answer' &&
      one.machineId === entry.machineId &&
      one.target === itemIdOf(entry)
  )
  if (action === undefined) {
    return null
  }
  const { tone, word, why } = sentState(action)
  const isOnItsWay =
    action.state === 'waiting' || action.state === 'sent' || action.state === 'done'
  const isHeld = action.state === 'waiting' && !hostWord(data, entry.machineId).isFresh
  const reached =
    { waiting: 0, sent: 1, done: entry.state === 'done' ? 3 : 2 }[action.state as 'done'] ?? 0
  return (
    <div className="track">
      <p>
        <strong>{words === undefined ? 'You answered this' : `You answered “${words}”`}</strong>
      </p>
      {isHeld ? (
        <State tone="away">
          Held until {machineLabel(data, entry.machineId)} is back. Kept for 24 hours
        </State>
      ) : isOnItsWay ? (
        <ol>
          {STEPS.map((step, index) => (
            <li
              key={step}
              className={index <= reached ? 'on' : undefined}
              aria-current={index === reached ? 'step' : undefined}
            >
              <i />
              <span>
                {step}
                {index === 0 && <small>{formatClock(Date.parse(action.createdAt))}</small>}
                {index === 2 && reached >= 2 && action.settledAt !== null && (
                  <small>{formatClock(Date.parse(action.settledAt))}</small>
                )}
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <State tone={tone}>
          {word}
          {why !== undefined && `. ${why}`}
        </State>
      )}
    </div>
  )
}
