import type { ReactNode } from 'react'
import { findAutomation } from './automations-page.js'
import { MachineName, Moment } from './cloud-pages.js'
import { sentState, type SentAction } from './console-actions.js'
import { useConsole, type ConsoleData } from './console-data.js'
import { State } from './console-icons.js'
import { ACTION_NAMES, count } from './console-text.js'
import { Empty, Loaded, Named, PageHead, RecordTable, Section } from './page-parts.js'
import { QuestionForm } from './question-form.js'
import { asOf, botName, findWork, ownerLabel, topLevelWork, whyNoWork } from './work-data.js'

/** What it was about, while the computer still lists it. */
function subjectOf(data: ConsoleData, { do: name, machineId, target }: SentAction): string | undefined {
  if (name === 'question.answer') {
    return findWork(data, machineId, `item:${target}`)?.title
  }
  if (name.startsWith('automation.') && name !== 'automation.create') {
    return findAutomation(data, machineId, `automation:${target}`)?.title
  }
  return botName(data, machineId, target)
}

function SentRow({ action }: { action: SentAction }): ReactNode {
  const { data } = useConsole()
  const subject = subjectOf(data, action)
  return (
    <Named
      name={ACTION_NAMES[action.do]}
      about={
        <>
          {subject === undefined ? '' : `${subject}, on `}
          <MachineName machineId={action.machineId} />
        </>
      }
    />
  )
}

export function InboxPage(): ReactNode {
  const { data, select } = useConsole()
  const asking = topLevelWork(data).filter((entry) => entry.state === 'needs_you')
  return (
    <>
      <PageHead
        title="Inbox"
        lede={
          asking.length === 0
            ? 'What your bots ask you, and what you sent them from here.'
            : `${count(asking.length, 'bot question waits', 'bot questions wait')} for you.`
        }
      />
      <Section title="Waiting for you">
        <Loaded resource={data.work} what="the questions">
          {() =>
            asking.length === 0 ? (
              <Empty>{whyNoWork(data) ?? 'Nobody waits for you.'}</Empty>
            ) : (
              <ul className="asks">
                {asking.map((entry) => (
                  <li key={`${entry.machineId}/${entry.id}/${entry.question?.id ?? ''}`}>
                    <header>
                      <h3>
                        <button
                          type="button"
                          className="link"
                          onClick={() => select({ kind: 'work', machineId: entry.machineId, id: entry.id })}
                        >
                          {entry.title}
                        </button>
                      </h3>
                      <small>
                        {ownerLabel(data, entry)} on <MachineName machineId={entry.machineId} />. {asOf(data, entry)}
                      </small>
                    </header>
                    {entry.question ? (
                      <QuestionForm entry={entry} question={entry.question} />
                    ) : (
                      <p className="quiet-text">It wants you to look. Open it in Kairo.</p>
                    )}
                  </li>
                ))}
              </ul>
            )
          }
        </Loaded>
      </Section>
      <Section title="Sent from here" note="What it said is never kept">
        <Loaded resource={data.actions} what="what you sent">
          {({ actions }) =>
            actions.length === 0 ? (
              <Empty>Answers, messages and changes you make here show up in this list, with how they went.</Empty>
            ) : (
              <RecordTable
                label="Sent from here"
                rows={actions}
                rowKey={(action) => action.id}
                columns={[
                  { label: 'What', render: (action) => <SentRow action={action} /> },
                  {
                    label: 'State',
                    render: (action) => {
                      const { tone, word, why } = sentState(action)
                      return (
                        <span className="named">
                          <State tone={tone}>{word}</State>
                          {why !== undefined && <small>{why}</small>}
                        </span>
                      )
                    }
                  },
                  {
                    label: 'When',
                    wideOnly: true,
                    render: (action) => <Moment at={action.settledAt ?? action.createdAt} />
                  }
                ]}
              />
            )
          }
        </Loaded>
      </Section>
    </>
  )
}

