import type { ConsoleBranch } from '@orca-cloud/connector-contract'
import { useState, type ReactNode } from 'react'
import { AskFirst, AwayNote } from './action-parts.js'
import { Asking, useReading } from './action-reading.js'
import type { ActionResult } from './console-actions.js'
import { useConsole, type WorkEntry } from './console-data.js'
import { Fact, Facts, Outside } from './page-parts.js'

type Sent = Extract<ActionResult, { ok: true }>

/** How making something went, with a link to it once its computer has said where it is. */
export function Made({ sent, what }: { sent: Sent; what: string }): ReactNode {
  const { made } = sent.answer
  return (
    <div className="ask" role="status">
      <p>
        {sent.action.state === 'done'
          ? what
          : 'Its computer hasn’t said yet how it went. Audit shows it once it has.'}
      </p>
      {made !== undefined && <Outside href={made.url}>Open {made.name}</Outside>}
    </div>
  )
}

function Form({
  entry,
  branch,
  onStale
}: {
  entry: WorkEntry
  branch: ConsoleBranch
  onStale: () => void
}): ReactNode {
  const [title, setTitle] = useState(branch.title || entry.title)
  const [body, setBody] = useState(branch.body)
  const [isDraft, setDraft] = useState(false)
  const { announce } = useConsole()
  const [sent, setSent] = useState<Sent | null>(null)
  if (sent !== null) {
    return (
      <Made
        sent={sent}
        what="The pull request is on GitHub. This page shows it once its computer has read it."
      />
    )
  }
  return (
    <div className="ask">
      <Facts>
        <Fact label="Project">{branch.repository}</Fact>
        <Fact label="Merges">
          {branch.branch} into {branch.base}
        </Fact>
      </Facts>
      <label className="field">
        Title
        <input
          type="text"
          value={title}
          maxLength={250}
          onChange={(event) => setTitle(event.target.value)}
        />
      </label>
      <label className="field">
        Description
        <textarea
          value={body}
          rows={8}
          maxLength={20_000}
          onChange={(event) => setBody(event.target.value)}
        />
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={isDraft}
          onChange={(event) => setDraft(event.target.checked)}
        />
        Create it as a draft
      </label>
      <AwayNote machineId={entry.machineId} isHeld={false} />
      {title.trim() !== '' && (
        <AskFirst
          isWide
          machineId={entry.machineId}
          label="Create pull request"
          yes="Create it"
          question="It appears on GitHub at once, for everyone who can see the project there."
          action={{
            do: 'pull.create',
            workId: entry.id,
            commit: branch.commit,
            base: branch.base,
            title,
            body,
            draft: isDraft
          }}
          done="The pull request is on GitHub."
          onDone={setSent}
          onRefused={({ code, message }) => {
            if (code === 'changed') {
              announce(message)
              onStale()
            }
          }}
        />
      )}
    </div>
  )
}

/** Out of the branch that this work left on its computer, which is read each time this opens. */
export function NewPull({ entry }: { entry: WorkEntry }): ReactNode {
  const reading = useReading(
    entry.machineId,
    { do: 'branch.open', workId: entry.id },
    ({ branch }) => branch
  )
  const { body: branch, read } = reading
  return (
    <>
      <Asking reading={reading} what="its branch" />
      {branch !== null && (
        <Form
          key={branch.commit + branch.base}
          entry={entry}
          branch={branch}
          onStale={() => void read()}
        />
      )}
    </>
  )
}
