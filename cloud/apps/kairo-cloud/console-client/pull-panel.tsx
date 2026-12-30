import type { ConsoleMergeWay, ConsolePull } from '@orca-cloud/connector-contract'
import { useState, type ReactNode } from 'react'
import { AskFirst, AwayNote, Problem, SentLately } from './action-parts.js'
import { Asking, useReading, useStep } from './action-reading.js'
import { useConsole, type WorkEntry } from './console-data.js'
import { State } from './console-icons.js'
import { CommentForm } from './comment-form.js'
import { count } from './console-text.js'
import { Fact, Facts, Outside } from './page-parts.js'
import { pullRequestFacts, standing } from './pull-requests.js'

const WAYS: Readonly<Record<ConsoleMergeWay, { label: string; how: string }>> = {
  merge: { label: 'Merge commit', how: 'with a merge commit' },
  squash: { label: 'Squash and merge', how: 'as one commit' },
  rebase: { label: 'Rebase and merge', how: 'by adding its commits one by one' }
}

const STOPS: Readonly<Record<NonNullable<ConsolePull['stop']>, string>> = {
  draft: 'It’s a draft. Mark it ready for review first.',
  conflicts:
    'It has conflicts with its base branch. A bot or someone in Kairo has to solve them first.',
  review: 'It needs an approving review on GitHub first.',
  behind: 'Its branch is behind its base branch. Update it on GitHub or in Kairo first.',
  rules: 'A rule of its base branch isn’t met yet. GitHub says which.',
  queue: 'Its repository merges through a queue. Add it to the queue on GitHub.',
  no_access: 'This computer’s GitHub sign-in may not merge here.',
  unread: 'GitHub is still working out whether it can be merged. Read it again in a moment.'
}

const shortCommit = (commit: string): string => commit.slice(0, 7)

type Parts = {
  machineId: string
  at: { workId: string; url: string }
  pull: ConsolePull
  onChange: () => void
}

function Checks({ checks }: { checks: ConsolePull['checks'] }): ReactNode {
  const { passed, running, failed } = checks
  if (passed + running + failed.length === 0) {
    return 'None ran'
  }
  const words = [
    ...(failed.length > 0 ? [`${failed.length} failed`] : []),
    ...(running > 0 ? [`${running} running`] : []),
    ...(passed > 0 ? [`${passed} passed`] : [])
  ]
  return (
    <>
      <State tone={failed.length > 0 ? 'bad' : running > 0 ? 'wait' : 'good'}>
        {words.join(', ')}
      </State>
      {failed.length > 0 && <small className="failed-checks">{failed.join(', ')}</small>}
    </>
  )
}

function Merge({ machineId, at, pull, onChange }: Parts): ReactNode {
  const { announce } = useConsole()
  const [picked, setPicked] = useState<ConsoleMergeWay | undefined>(pull.ways[0])
  if (picked === undefined) {
    return pull.stop === undefined ? null : <p className="muted note">{STOPS[pull.stop]}</p>
  }
  const allPassed = pull.checks.running + pull.checks.failed.length === 0
  return (
    <>
      {pull.ways.length > 1 && (
        <label className="field">
          How to merge
          <select
            value={picked}
            onChange={(event) => setPicked(pull.ways.find((way) => way === event.target.value))}
          >
            {pull.ways.map((way) => (
              <option key={way} value={way}>
                {WAYS[way].label}
              </option>
            ))}
          </select>
        </label>
      )}
      <AskFirst
        // Asking again for another way or commit starts over.
        key={`${picked} ${pull.commit}`}
        withCode
        isWide
        machineId={machineId}
        label={WAYS[picked].label}
        yes="Merge it"
        question={`${allPassed ? '' : 'Not every check has passed. '}Commit ${shortCommit(pull.commit)} of ${pull.branch} goes into ${pull.base} ${WAYS[picked].how}. This can’t be taken back from here.`}
        action={{ do: 'pull.merge', ...at, commit: pull.commit, way: picked }}
        done="Merged on GitHub."
        onDone={onChange}
        onRefused={({ code, message }) => {
          if (code === 'changed') {
            announce(message)
            onChange()
          }
        }}
      />
    </>
  )
}

function AskReview({ machineId, at, pull, onChange }: Parts): ReactNode {
  const { step, isBusy, problem } = useStep(machineId, onChange)
  const [person, setPerson] = useState(pull.people[0])
  if (person === undefined) {
    return null
  }
  return (
    <div className="ask">
      <label className="field">
        Ask for a review
        <select value={person} onChange={(event) => setPerson(event.target.value)}>
          {pull.people.map((login) => (
            <option key={login}>{login}</option>
          ))}
        </select>
      </label>
      <Problem>{problem}</Problem>
      <button
        type="button"
        className="button"
        disabled={isBusy}
        onClick={() =>
          void step(
            { do: 'pull.review', ...at, people: [person] },
            `${person} was asked for a review.`
          )
        }
      >
        {isBusy ? 'One moment' : `Ask ${person}`}
      </button>
    </div>
  )
}

/** What is likely wanted next: a draft made ready, or failed checks run again. */
function OneStep({ machineId, at, pull, onChange }: Parts): ReactNode {
  const { step, isBusy, problem } = useStep(machineId, onChange)
  const failed = pull.checks.failed.length
  if (pull.state !== 'draft' && failed === 0) {
    return null
  }
  const next = (): Promise<void> =>
    pull.state === 'draft'
      ? step({ do: 'pull.ready', ...at }, 'It’s ready for review.')
      : step({ do: 'pull.rerun', ...at, commit: pull.commit }, 'GitHub runs them again.')
  const label =
    pull.state === 'draft' ? 'Mark ready for review' : `Rerun ${count(failed, 'failed check')}`
  return (
    <>
      <button
        type="button"
        className="button is-block"
        disabled={isBusy}
        onClick={() => void next()}
      >
        {isBusy ? 'One moment' : label}
      </button>
      <Problem>{problem}</Problem>
    </>
  )
}

/** One pull request, read from GitHub by the computer that has it each time it opens. */
export function PullPanel({ entry, url }: { entry: WorkEntry; url: string }): ReactNode {
  const { machineId, id: workId } = entry
  const known = entry.pullRequests?.find((pr) => pr.url === url)
  const at = { workId, url }
  const reading = useReading(machineId, { do: 'pull.open', ...at }, ({ pull }) => pull)
  const { body: pull, read } = reading
  const isOpen = pull?.state === 'open' || pull?.state === 'draft'
  const now =
    pull === null
      ? undefined
      : { ref: '', url, state: pull.state, review: pull.review, conflicts: pull.conflicts }
  const shown = now ?? known
  const parts = pull === null ? null : { machineId, at, pull, onChange: () => void read() }
  return (
    <>
      <Outside href={url}>Open on GitHub</Outside>
      <Facts>
        <Fact label="State">
          <State tone={shown === undefined ? 'away' : standing(shown).tone}>
            {shown === undefined ? 'Not read yet' : standing(shown).words}
          </State>
        </Fact>
        {pull !== null && (
          <Fact label="Merges">
            {pull.branch} into {pull.base}
          </Fact>
        )}
        {pull !== null && isOpen && (
          <Fact label="Checks">
            <Checks checks={pull.checks} />
          </Fact>
        )}
        {shown !== undefined &&
          pullRequestFacts({ ...shown, ...(pull === null ? {} : { checks: undefined }) }).map(
            ({ label, tone, word }) => (
              <Fact key={label} label={label}>
                <State tone={tone}>{word}</State>
              </Fact>
            )
          )}
        {pull !== null && pull.asked.length > 0 && (
          <Fact label="Asked">{pull.asked.join(', ')}</Fact>
        )}
      </Facts>
      <Asking reading={reading} what="this pull request" />
      {parts !== null && isOpen && (
        <>
          <OneStep {...parts} />
          <Merge key={parts.pull.ways.join()} {...parts} />
          {/* Someone else to ask starts the choice over. */}
          <AskReview key={parts.pull.people.join()} {...parts} />
        </>
      )}
      {parts !== null && (
        <CommentForm
          machineId={machineId}
          commentOf={(text) => ({ do: 'pull.comment', ...at, text })}
          place="GitHub"
        />
      )}
      {parts !== null && <AwayNote machineId={machineId} isHeld={false} />}
      <SentLately machineId={machineId} target={workId} only="pull." />
    </>
  )
}
