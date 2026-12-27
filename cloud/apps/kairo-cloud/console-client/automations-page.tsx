import type { ConsoleAutomation } from '@orca-cloud/connector-contract'
import { useState, type ReactNode } from 'react'
import { AskFirst, Problem, SentLately, useAction } from './action-parts.js'
import { EditAutomation } from './automation-form.js'
import { MachineName } from './cloud-pages.js'
import { whyNoActions } from './console-actions.js'
import { hostState, machineLabel, useConsole, type AutomationEntry, type ConsoleData } from './console-data.js'
import { State, type Tone } from './console-icons.js'
import { count, formatExact, formatWhen } from './console-text.js'
import { Empty, Fact, Facts, Loaded, Named, PageHead, RecordTable, Section } from './page-parts.js'
import { When } from './work-parts.js'
import { botName, hostWord, stamp, whyNoWork } from './work-data.js'

type Run = NonNullable<AutomationEntry['lastRun']>
const RUNS: Readonly<Record<Run['state'], { tone: Tone; word: string }>> = {
  running: { tone: 'good', word: 'Running' },
  done: { tone: 'done', word: 'Done' },
  failed: { tone: 'bad', word: 'Failed' },
  stopped: { tone: 'quiet', word: 'Stopped' },
  skipped: { tone: 'quiet', word: 'Skipped' }
}

const idOf = (entry: AutomationEntry): string => entry.id.replace(/^automation:/, '')

export function automationsOf(data: ConsoleData): AutomationEntry[] {
  return (data.work.body?.records ?? [])
    .filter((row): row is AutomationEntry => row.kind === 'automation')
    .toSorted((a, b) => (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity) || a.title.localeCompare(b.title))
}

export const findAutomation = (data: ConsoleData, machineId: string, id: string): AutomationEntry | undefined =>
  automationsOf(data).find((entry) => entry.machineId === machineId && entry.id === id)

export function automationAbout(data: ConsoleData, entry: AutomationEntry): string {
  const by =
    entry.botId === undefined ? (entry.project ?? 'A project') : (botName(data, entry.machineId, entry.botId) ?? 'A bot')
  return `${by} on ${machineLabel(data, entry.machineId)}`
}

const startsOn = (entry: AutomationEntry): string => {
  const events = entry.events?.join(', ')
  return [entry.schedule, events === undefined ? undefined : `Events: ${events}`].filter(Boolean).join('. ') || 'By hand'
}

function AutomationState({ entry }: { entry: AutomationEntry }): ReactNode {
  const { data } = useConsole()
  if (!hostWord(data, entry.machineId).isFresh) {
    return <State tone="away">{entry.state === 'on' ? 'Was on' : 'Was paused'}</State>
  }
  return entry.state === 'on' ? <State tone="good">On</State> : <State tone="quiet">Paused</State>
}

function LastRun({ run }: { run: Run | undefined }): ReactNode {
  if (run === undefined) {
    return <span className="quiet-text">Never</span>
  }
  const { tone, word } = RUNS[run.state]
  return <State tone={tone}>{word}</State>
}

function NextRun({ entry }: { entry: AutomationEntry }): ReactNode {
  if (entry.nextRunAt === undefined) {
    return <span className="quiet-text">{entry.state === 'paused' ? 'Paused' : 'On its events'}</span>
  }
  const at = stamp(entry.nextRunAt)
  return (
    <time dateTime={at} title={formatExact(at)}>
      {formatWhen(at)}
    </time>
  )
}

function Controls({ entry, onEdit }: { entry: AutomationEntry; onEdit: (opened: ConsoleAutomation) => void }): ReactNode {
  const { data, select } = useConsole()
  const { machineId, lastRun } = entry
  const automationId = idOf(entry)
  const { act, isBusy, problem } = useAction(machineId)
  const host = data.hosts.body?.hosts.find((one) => one.machineId === machineId)
  const isAway = host === undefined || hostState(host) !== 'online'
  const isPaused = entry.state === 'paused'
  const pause = { do: 'automation.pause', automationId, paused: !isPaused } as const

  const open = async (): Promise<void> => {
    const result = await act({ do: 'automation.open', automationId })
    if (result.ok && result.answer.automation) {
      onEdit(result.answer.automation)
    }
  }
  return (
    <>
      <div className="buttons">
        <button
          type="button"
          className="button"
          disabled={isBusy}
          onClick={() => void act(pause, { done: isPaused ? 'It’s on again.' : 'It’s paused.' })}
        >
          {isPaused ? 'Resume' : 'Pause'}
        </button>
        <button type="button" className="button" disabled={isBusy || isAway} onClick={() => void open()}>
          Edit
        </button>
        {lastRun?.state === 'running' && lastRun.canStop === true ? (
          <AskFirst
            label="Stop the run"
            question="Its agent stops where it is, and the run counts as ended. What it already did stays."
            yes="Stop it"
            action={{ do: 'automation.stop', automationId, runId: lastRun.id }}
            machineId={machineId}
            done="The run is stopped."
          />
        ) : (
          <AskFirst
            label="Run now"
            question="It starts at once on that computer, beside its schedule."
            yes="Run it"
            action={{ do: 'automation.run', automationId }}
            machineId={machineId}
            done="It’s running."
          />
        )}
        <AskFirst
          label="Delete"
          question="It’s gone from Kairo too, with its schedule. This can’t be undone."
          yes="Delete it"
          action={{ do: 'automation.delete', automationId }}
          machineId={machineId}
          done="The automation is deleted."
          withCode
          onDone={() => select(null)}
        />
      </div>
      {isAway && <p className="fine-print">It can be edited while its computer is on.</p>}
      {lastRun?.state === 'running' && lastRun.canStop !== true && (
        <p className="fine-print">The run that is on now can only be stopped in Kairo.</p>
      )}
      <Problem>{problem}</Problem>
    </>
  )
}

export function AutomationDetails({ entry }: { entry: AutomationEntry }): ReactNode {
  const { data, select } = useConsole()
  const [opened, setOpened] = useState<ConsoleAutomation | null>(null)
  const { machineId, botId, lastRun } = entry
  const why = whyNoActions(data, machineId)
  if (opened !== null) {
    return (
      <EditAutomation
        // Another version starts the form over.
        key={opened.version}
        machineId={machineId}
        automationId={idOf(entry)}
        opened={opened}
        onOpened={setOpened}
        onClose={() => setOpened(null)}
      />
    )
  }
  return (
    <>
      <Facts>
        <Fact label="State">
          <AutomationState entry={entry} />
        </Fact>
        <Fact label="Starts">{startsOn(entry)}</Fact>
        <Fact label="Next run">
          <NextRun entry={entry} />
        </Fact>
        <Fact label="Last run">
          <LastRun run={lastRun} />
          {lastRun !== undefined && (
            <small className="under">
              Started <When at={lastRun.startedAt} />
              {lastRun.byHand ? ', by hand' : ''}
            </small>
          )}
        </Fact>
        {botId !== undefined && (
          <Fact label="Bot">
            <button type="button" className="link" onClick={() => select({ kind: 'bot', machineId, botId })}>
              {botName(data, machineId, botId) ?? 'A bot'}
            </button>
          </Fact>
        )}
        <Fact label="Host">
          <button type="button" className="link" onClick={() => select({ kind: 'host', machineId })}>
            {machineLabel(data, machineId)}
          </button>
        </Fact>
      </Facts>
      {why === null ? <Controls entry={entry} onEdit={setOpened} /> : <p className="fine-print">{why}</p>}
      <SentLately machineId={machineId} target={idOf(entry)} />
      <p className="fine-print">What it tells its agent stays on the computer. It’s read from there when you edit it.</p>
    </>
  )
}

export function AutomationsPage(): ReactNode {
  const { data, select, selection } = useConsole()
  const automations = automationsOf(data)
  const on = automations.filter((entry) => entry.state === 'on').length
  return (
    <>
      <PageHead title="Automations" lede="What your computers do by themselves, on a schedule or when something happens." />
      <Loaded resource={data.work} what="automations">
        {() => (
          <Section
            title={automations.length === 0 ? 'Automations' : `${on} of ${count(automations.length, 'automation')} on`}
            note={
              <button type="button" className="button" onClick={() => select({ kind: 'new-automation' })}>
                New automation
              </button>
            }
          >
            {automations.length === 0 ? (
              <Empty>
                {whyNoWork(data) ?? 'There is none yet. An automation made in Kairo appears here by itself.'}
              </Empty>
            ) : (
              <RecordTable
                label="Automations"
                rows={automations}
                rowKey={(entry) => `${entry.machineId}/${entry.id}`}
                onOpen={(entry) => select({ kind: 'automation', machineId: entry.machineId, id: entry.id })}
                isOpen={(entry) =>
                  selection?.kind === 'automation' &&
                  selection.machineId === entry.machineId &&
                  selection.id === entry.id
                }
                columns={[
                  {
                    label: 'Automation',
                    render: (entry) => (
                      <Named
                        name={entry.title}
                        about={
                          <>
                            {startsOn(entry)}, on <MachineName machineId={entry.machineId} />
                          </>
                        }
                      />
                    )
                  },
                  { label: 'State', render: (entry) => <AutomationState entry={entry} /> },
                  { label: 'Next run', wideOnly: true, render: (entry) => <NextRun entry={entry} /> },
                  { label: 'Last run', wideOnly: true, render: (entry) => <LastRun run={entry.lastRun} /> }
                ]}
              />
            )}
          </Section>
        )}
      </Loaded>
    </>
  )
}
