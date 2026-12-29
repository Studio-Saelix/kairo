import type { ConsoleAutomation } from '@orca-cloud/connector-contract'
import { useState, type ReactNode } from 'react'
import { AskFirst, Problem, SentLately, useAction } from './action-parts.js'
import {
  KIND_ICONS,
  RUNS,
  automationIdOf,
  automationKind,
  automationOwner,
  automationsOf,
  nextRun,
  startsOn
} from './automation-data.js'
import { EditAutomation } from './automation-form.js'
import { MachineName } from './cloud-parts.js'
import { whyNoActions } from './console-actions.js'
import { hostState, machineLabel, useConsole, type AutomationEntry } from './console-data.js'
import { Icon } from './console-icons.js'
import { formatDay, formatExact } from './console-text.js'
import { useView } from './console-view.js'
import { BotLine } from './bot-line.js'
import { Fact, Facts, Loaded, PageHead, Switch } from './page-parts.js'
import { hostWord, stamp, whyNoWork } from './work-data.js'

function NextRun({ entry }: { entry: AutomationEntry }): ReactNode {
  const { data } = useConsole()
  if (entry.state === 'paused') {
    return 'Paused'
  }
  if (entry.nextRunAt === undefined) {
    return hostWord(data, entry.machineId).isFresh
      ? 'On the next one'
      : `When ${machineLabel(data, entry.machineId)} is back`
  }
  const { day, clock } = nextRun(entry.nextRunAt)
  return (
    <time dateTime={stamp(entry.nextRunAt)} title={formatExact(stamp(entry.nextRunAt))}>
      {day}, {clock}
    </time>
  )
}

function LastRun({ entry }: { entry: AutomationEntry }): ReactNode {
  const { lastRun } = entry
  if (lastRun === undefined) {
    return 'Not run yet'
  }
  return lastRun.state === 'running'
    ? 'Running'
    : `${RUNS[lastRun.state].word}, ${formatDay(lastRun.startedAt)}`
}

function OnSwitch({ entry }: { entry: AutomationEntry }): ReactNode {
  const { data } = useConsole()
  const { act, isBusy } = useAction(entry.machineId)
  const isOn = entry.state === 'on'
  return (
    <Switch
      on={isOn}
      label={entry.title}
      disabled={isBusy || whyNoActions(data, entry.machineId) !== null}
      onChange={() =>
        void act(
          { do: 'automation.pause', automationId: automationIdOf(entry), paused: isOn },
          { done: isOn ? 'It’s paused.' : 'It’s on again.' }
        )
      }
    />
  )
}

function Row({ entry }: { entry: AutomationEntry }): ReactNode {
  const { data, select, selection } = useConsole()
  const { project } = useView()
  const isOpen =
    selection?.kind === 'automation' &&
    selection.machineId === entry.machineId &&
    selection.id === entry.id
  const about = [automationOwner(data, entry), project === '' ? entry.project : undefined]
  return (
    <div className="table-row" data-on={isOpen || undefined}>
      <button
        type="button"
        onClick={() => select({ kind: 'automation', machineId: entry.machineId, id: entry.id })}
      >
        <Icon name={KIND_ICONS[automationKind(entry)]} size={16} />
        <span>
          <strong>{entry.title}</strong>
          <small>{about.filter(Boolean).join(', ')}</small>
        </span>
      </button>
      <span className="cell">{startsOn(data, entry)}</span>
      <span className="cell">
        <NextRun entry={entry} />
      </span>
      <span className={entry.lastRun?.state === 'failed' ? 'cell is-bad' : 'cell'}>
        <LastRun entry={entry} />
      </span>
      <OnSwitch entry={entry} />
    </div>
  )
}

export function AutomationsPage(): ReactNode {
  const { data, select } = useConsole()
  const { project, automationKind: kind } = useView()
  const all = automationsOf(data, project)
  const automations = all.filter((entry) => kind === 'all' || automationKind(entry) === kind)
  return (
    <>
      <PageHead
        title="Automations"
        lede="What starts your bots without you"
        end={
          <button
            type="button"
            className="button"
            onClick={() => select({ kind: 'new-automation' })}
          >
            <Icon name="plus" size={15} />
            New automation
          </button>
        }
      />
      <Loaded resource={data.work} what="automations">
        {() =>
          automations.length === 0 ? (
            <p className="nothing-here">
              {all.length > 0
                ? 'None of this kind.'
                : project === ''
                  ? (whyNoWork(data) ??
                    'There is none yet. An automation made in Kairo appears here by itself.')
                  : 'None for this project.'}
            </p>
          ) : (
            <div className="table">
              <div className="table-head">
                <span>Name</span>
                <span>Starts</span>
                <span>Next</span>
                <span>Last run</span>
                <span className="number">On</span>
              </div>
              {automations.map((entry) => (
                <Row key={`${entry.machineId}/${entry.id}`} entry={entry} />
              ))}
            </div>
          )
        }
      </Loaded>
    </>
  )
}

function Buttons({
  entry,
  onEdit
}: {
  entry: AutomationEntry
  onEdit: (opened: ConsoleAutomation) => void
}): ReactNode {
  const { data, select } = useConsole()
  const { machineId, lastRun } = entry
  const automationId = automationIdOf(entry)
  const { act, isBusy, problem } = useAction(machineId)
  const host = data.hosts.body?.hosts.find((one) => one.machineId === machineId)
  const isAway = host === undefined || hostState(host) !== 'online'

  const open = async (): Promise<void> => {
    const result = await act({ do: 'automation.open', automationId })
    if (result.ok && result.answer.automation) {
      onEdit(result.answer.automation)
    }
  }
  return (
    <>
      {isAway && <p className="muted note">It can be edited while its computer is on.</p>}
      <div className="buttons">
        <button
          type="button"
          className="button"
          disabled={isBusy || isAway}
          onClick={() => void open()}
        >
          Edit
        </button>
        {lastRun?.state === 'running' && lastRun.canStop === true && (
          <AskFirst
            label="Stop the run"
            question="Its agent stops where it is, and the run counts as ended. What it already did stays."
            yes="Stop it"
            action={{ do: 'automation.stop', automationId, runId: lastRun.id }}
            machineId={machineId}
            done="The run is stopped."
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
      {lastRun?.state === 'running' && lastRun.canStop !== true && (
        <p className="muted note">The run that is on now can only be stopped in Kairo.</p>
      )}
      <Problem>{problem}</Problem>
    </>
  )
}

function RunNow({ entry }: { entry: AutomationEntry }): ReactNode {
  const { data } = useConsole()
  const { isFresh } = hostWord(data, entry.machineId)
  const why = whyNoActions(data, entry.machineId)
  return (
    <>
      {why === null && (
        <AskFirst
          label={
            <>
              <Icon name="play" size={15} />
              Run now
            </>
          }
          question="It starts at once on that computer, beside its schedule."
          yes="Run it"
          action={{ do: 'automation.run', automationId: automationIdOf(entry) }}
          machineId={entry.machineId}
          done="It’s running."
          isWide
        />
      )}
      <p className="muted note">
        {why ?? (
          <>
            {isFresh ? 'Runs on ' : 'This only happens if it’s back within 5 minutes: '}
            <MachineName machineId={entry.machineId} />.
          </>
        )}
      </p>
    </>
  )
}

export function AutomationDetails({ entry }: { entry: AutomationEntry }): ReactNode {
  const { data } = useConsole()
  const [opened, setOpened] = useState<ConsoleAutomation | null>(null)
  const { machineId, botId, lastRun } = entry
  if (opened !== null) {
    return (
      <EditAutomation
        // Another version starts the form over.
        key={opened.version}
        machineId={machineId}
        automationId={automationIdOf(entry)}
        opened={opened}
        onOpened={setOpened}
        onClose={() => setOpened(null)}
      />
    )
  }
  return (
    <>
      <div className="switch-line">
        <OnSwitch entry={entry} />
        <span>{entry.state === 'on' ? 'On' : 'Paused'}</span>
      </div>
      <Facts>
        <Fact label="Project">{entry.project ?? 'Not reported yet'}</Fact>
        <Fact label="Starts">{startsOn(data, entry)}</Fact>
        <Fact label="Next">
          <NextRun entry={entry} />
        </Fact>
        <Fact label="Host">
          <MachineName machineId={machineId} />
        </Fact>
      </Facts>
      <RunNow entry={entry} />
      <h3>Last runs</h3>
      {lastRun === undefined ? (
        <p className="muted">Not run yet.</p>
      ) : (
        <Facts>
          <Fact label={formatDay(lastRun.startedAt)}>
            <span className={lastRun.state === 'failed' ? 'is-bad' : undefined}>
              {RUNS[lastRun.state].word}
              {lastRun.byHand && ', started by hand'}
            </span>
          </Fact>
        </Facts>
      )}
      {botId !== undefined && (
        <>
          <h3>Bot</h3>
          <BotLine machineId={machineId} botId={botId} />
        </>
      )}
      {whyNoActions(data, machineId) === null && <Buttons entry={entry} onEdit={setOpened} />}
      <SentLately machineId={machineId} target={automationIdOf(entry)} />
      <p className="muted note">
        What it tells its agent stays on the computer. It’s read from there when you edit it.
      </p>
    </>
  )
}
