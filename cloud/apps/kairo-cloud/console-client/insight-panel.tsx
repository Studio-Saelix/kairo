import type { ReactNode } from 'react'
import { useConsole } from './console-data.js'
import { KairoMark } from './console-icons.js'
import { formatClock } from './console-text.js'
import { hasProjects, type Page } from './console-routes.js'
import { useView } from './console-view.js'
import { noticesFrom } from './overview-notices.js'

const FIRST_NOTICES = 4

/** What is worth knowing about the page. It's worked out from what the page already has, with no AI. */
export function InsightPanel({ page }: { page: Page }): ReactNode {
  const { data, select, go } = useConsole()
  const { project } = useView()
  const notices = noticesFrom(data).slice(0, FIRST_NOTICES)
  return (
    <>
      <header className="insight-head">
        <span className="figure-value">
          <KairoMark height={22} />
        </span>
        <span>
          <strong>{page.label}</strong>
          <small>
            Reads this page{data.work.readAt !== null && `, ${formatClock(data.work.readAt)}`}
            {hasProjects(page) && project !== '' && `, only ${project}`}
          </small>
        </span>
      </header>
      <div className="messages insight">
        {notices.length > 0 && (
          <section className="worth-knowing">
            <h3>Worth knowing</h3>
            {notices.map(({ key, title, detail, selection }) => (
              <button
                key={key}
                type="button"
                disabled={selection === undefined}
                onClick={() => selection !== undefined && select(selection)}
              >
                <span>
                  <strong>{title}</strong>
                  <small>{detail}</small>
                </span>
              </button>
            ))}
            <small className="fine-print">Worked out by Kairo Cloud, without AI</small>
          </section>
        )}
        <section className="no-ai">
          <strong>No AI is connected</strong>
          <p>
            Kairo Cloud can’t connect one yet. Then you can ask about this page here and get
            reports.
          </p>
          <button type="button" className="button" onClick={() => go('/admin/page-insight')}>
            What it will read
          </button>
        </section>
      </div>
    </>
  )
}
