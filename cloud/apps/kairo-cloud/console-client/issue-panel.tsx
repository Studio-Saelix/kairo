import type { ConsoleIssue } from '@orca-cloud/connector-contract'
import { useState, type ReactNode } from 'react'
import { AwayNote, Problem, SentLately, useAction } from './action-parts.js'
import { Asking, useReading, useStep } from './action-reading.js'
import { CommentForm } from './comment-form.js'
import { useConsole, type WorkEntry } from './console-data.js'
import { Fact, Facts, NotReported, Outside } from './page-parts.js'
import { openIn, toolAllows, toolOf } from './work-data.js'

type At = { workId: string; key: string }

function Move({
  machineId,
  at,
  issue,
  onChange
}: {
  machineId: string
  at: At
  issue: ConsoleIssue
  onChange: () => void
}): ReactNode {
  const { step, isBusy, problem } = useStep(machineId, onChange)
  const [to, setTo] = useState(issue.states[0]?.id)
  const next = issue.states.find(({ id }) => id === to)
  if (next === undefined) {
    return <p className="muted note">Its tool offers no other state for it now.</p>
  }
  const move = { do: 'issue.move', ...at, from: issue.state, to: next.id } as const
  return (
    <div className="ask">
      <label className="field">
        Move it to
        <select value={to} onChange={(event) => setTo(event.target.value)}>
          {issue.states.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <Problem>{problem}</Problem>
      <button
        type="button"
        className="button"
        disabled={isBusy}
        onClick={() => void step(move, `Moved to ${next.name}.`)}
      >
        {isBusy ? 'One moment' : `Move to ${next.name}`}
      </button>
    </div>
  )
}

function LinkPull({ entry, at, tool }: { entry: WorkEntry; at: At; tool: string }): ReactNode {
  const { act, isBusy, problem } = useAction(entry.machineId)
  const pulls = entry.pullRequests ?? []
  return (
    <section>
      <h3>Link a pull request</h3>
      {tool === 'GitHub' && (
        <p className="muted note">
          This adds “Closes {at.key}” to the pull request, so merging it closes the issue too.
        </p>
      )}
      <div className="buttons">
        {pulls.map(({ ref, url }) => (
          <button
            key={url}
            type="button"
            className="button"
            disabled={isBusy}
            onClick={() =>
              void act({ do: 'issue.link', ...at, url }, { done: `${ref} is linked.` })
            }
          >
            {ref}
          </button>
        ))}
      </div>
      <Problem>{problem}</Problem>
    </section>
  )
}

/** One issue, read from its project tool by the computer that has it each time it opens. */
export function IssuePanel({
  entry,
  issue: known
}: {
  entry: WorkEntry
  issue: NonNullable<WorkEntry['issue']>
}): ReactNode {
  const { data } = useConsole()
  const { machineId, id: workId } = entry
  const at = { workId, key: known.key }
  const reading = useReading(machineId, { do: 'issue.open', ...at }, ({ issue }) => issue)
  const { body: issue, read } = reading
  const tool = toolOf(known)
  const allows = (what: string): boolean => toolAllows(data, machineId, known, what)
  const state = issue?.state ?? known.state?.name
  return (
    <>
      {known.url !== undefined && <Outside href={known.url}>{openIn(tool)}</Outside>}
      <Facts>
        <Fact label="Issue">{known.key}</Fact>
        <Fact label="State">{state ?? <NotReported>Not read yet</NotReported>}</Fact>
        {known.project !== undefined && <Fact label="Project">{known.project}</Fact>}
      </Facts>
      <Asking reading={reading} what="this issue" />
      {issue !== null && allows('move') && (
        <Move
          key={JSON.stringify(issue)}
          machineId={machineId}
          at={at}
          issue={issue}
          onChange={() => void read()}
        />
      )}
      {issue !== null && allows('link_pull_request') && (entry.pullRequests?.length ?? 0) > 0 && (
        <LinkPull entry={entry} at={at} tool={tool} />
      )}
      {issue !== null && allows('comment') && (
        <CommentForm
          machineId={machineId}
          place={tool}
          commentOf={(text) => ({ do: 'issue.comment', ...at, text })}
        />
      )}
      {issue !== null && <AwayNote machineId={machineId} isHeld={false} />}
      <SentLately machineId={machineId} target={workId} only="issue." />
    </>
  )
}
