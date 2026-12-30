import type { ConsolePlaces } from '@orca-cloud/connector-contract'
import { useState, type FormEvent, type ReactNode } from 'react'
import { AwayNote, Problem, useAction } from './action-parts.js'
import { Asking, useReading } from './action-reading.js'
import { whyNoActions, type ActionResult } from './console-actions.js'
import { machineLabel, useConsole } from './console-data.js'
import { Made } from './new-pull.js'
import { Empty } from './page-parts.js'
import { issueToolsOf, type IssueTool } from './work-data.js'

const keyOf = ({ machineId, id }: IssueTool): string => JSON.stringify([machineId, id])

function Fields({ tool, places }: { tool: IssueTool; places: ConsolePlaces }): ReactNode {
  const { act, isBusy, problem } = useAction(tool.machineId)
  const [sent, setSent] = useState<Extract<ActionResult, { ok: true }> | null>(null)
  if (sent !== null) {
    return <Made sent={sent} what={`Your issue is in ${tool.name}.`} />
  }
  if (places.length === 0) {
    return <Empty>This computer has no project in {tool.name} that takes a new issue.</Empty>
  }
  const make = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    if (isBusy) {
      return
    }
    const result = await act(
      {
        do: 'issue.create',
        tool: tool.id,
        place: String(form.get('place')),
        title: String(form.get('title') ?? '').trim(),
        text: String(form.get('text') ?? '').replaceAll('\r\n', '\n')
      },
      { done: `Your issue is in ${tool.name}.` }
    )
    if (result.ok) {
      setSent(result)
    }
  }
  return (
    <form className="ask" onSubmit={(event) => void make(event)} aria-busy={isBusy}>
      <label className="field">
        Project
        <select name="place">
          {places.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        Title
        <input name="title" type="text" maxLength={250} required />
      </label>
      <label className="field">
        Description
        <textarea name="text" rows={6} maxLength={20_000} />
      </label>
      <Problem>{problem}</Problem>
      <button type="submit" className="button" disabled={isBusy}>
        {isBusy ? 'One moment' : 'Create'}
      </button>
    </form>
  )
}

function InTool({ tool }: { tool: IssueTool }): ReactNode {
  const reading = useReading(
    tool.machineId,
    { do: 'places.open', tool: tool.id },
    ({ places }) => places
  )
  return (
    <>
      <AwayNote machineId={tool.machineId} isHeld={false} />
      <Asking reading={reading} what={`its projects in ${tool.name}`} />
      {reading.body !== null && <Fields tool={tool} places={reading.body} />}
    </>
  )
}

export function NewIssue(): ReactNode {
  const { data } = useConsole()
  const [picked, setPicked] = useState<string | null>(null)
  const all = issueToolsOf(data)
  const tools = all.filter((tool) => whyNoActions(data, tool.machineId, 'pulls') === null)
  const tool = tools.find((entry) => keyOf(entry) === picked) ?? tools[0]
  if (tool === undefined) {
    const [first] = all
    return (
      <Empty>
        {first === undefined
          ? 'None of your computers is signed in to a project tool yet. Sign in to one in Kairo.'
          : whyNoActions(data, first.machineId, 'pulls')}
      </Empty>
    )
  }
  return (
    <>
      <label className="field">
        Where
        <select value={keyOf(tool)} onChange={(event) => setPicked(event.target.value)}>
          {tools.map((entry) => (
            <option key={keyOf(entry)} value={keyOf(entry)}>
              {entry.name} through {machineLabel(data, entry.machineId)}
            </option>
          ))}
        </select>
      </label>
      <InTool key={keyOf(tool)} tool={tool} />
    </>
  )
}
