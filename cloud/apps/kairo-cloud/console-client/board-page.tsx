import type { ReactNode } from 'react'
import { MachineName } from './cloud-pages.js'
import { useConsole } from './console-data.js'
import { count } from './console-text.js'
import { Empty, Loaded, Named, PageHead, RecordTable, Section } from './page-parts.js'
import { LANES, isClosed, leftOutNotes, ownerLabel, topLevelWork, whyNoWork } from './work-data.js'
import { WorkCard, WorkState, WorkTime } from './work-parts.js'

export function BoardPage(): ReactNode {
  const { data, select, selection } = useConsole()
  const work = topLevelWork(data)
  const closed = work.filter(isClosed)
  const open = work.length - closed.length
  const leftOut = leftOutNotes(data)
  return (
    <>
      <PageHead
        title="Board"
        lede={open === 0 ? 'What your bots have on their lists.' : `${count(open, 'piece')} of work, by what each one does now.`}
      />
      <Loaded resource={data.work} what="the board">
        {() =>
          work.length === 0 ? (
            <Empty>{whyNoWork(data) ?? 'Nothing is on a bot’s list. New work appears here by itself.'}</Empty>
          ) : (
            <>
              <div className="lanes">
                {LANES.map(({ state, label }) => {
                  const cards = work.filter((entry) => entry.state === state)
                  return (
                    <section key={state} aria-label={label} data-empty={cards.length === 0 || undefined}>
                      <h2>
                        {label} <small>{cards.length}</small>
                      </h2>
                      {cards.length === 0 && <p className="quiet-text">None</p>}
                      {cards.map((entry) => (
                        <WorkCard key={`${entry.machineId}/${entry.id}`} entry={entry} />
                      ))}
                    </section>
                  )
                })}
              </div>
              {leftOut.length > 0 && <p className="lanes-note">{leftOut.join(', ')}. Open Kairo there to see them.</p>}
              {closed.length > 0 && (
                <Section title="Closed lately" note="Kept for 7 days">
                  <RecordTable
                    label="Closed lately"
                    rows={closed}
                    rowKey={(entry) => `${entry.machineId}/${entry.id}`}
                    onOpen={(entry) => select({ kind: 'work', machineId: entry.machineId, id: entry.id })}
                    isOpen={(entry) =>
                      selection?.kind === 'work' &&
                      selection.machineId === entry.machineId &&
                      selection.id === entry.id
                    }
                    columns={[
                      {
                        label: 'Work',
                        render: (entry) => (
                          <Named
                            name={entry.title}
                            about={
                              <>
                                {ownerLabel(data, entry)} on <MachineName machineId={entry.machineId} />
                              </>
                            }
                          />
                        )
                      },
                      { label: 'Result', render: (entry) => <WorkState entry={entry} /> },
                      { label: 'Closed', wideOnly: true, render: (entry) => <WorkTime entry={entry} /> }
                    ]}
                  />
                </Section>
              )}
            </>
          )
        }
      </Loaded>
    </>
  )
}
