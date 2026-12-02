import { describe, expect, it } from 'vitest'
import {
  renderArtifactsPage,
  renderAuditPage,
  renderConnectorsPage,
  renderDeliveriesPage,
  renderHostsPage,
  renderOverviewPage
} from './console-pages.js'

const session = { email: 'ops@example.test', displayName: 'Ops' }
const base = { session, csrfToken: 'csrf-value', operator: true }

describe('console page states', () => {
  it('renders a failed section as an error with a retry, never as an empty table', () => {
    const html = renderHostsPage({
      ...base,
      hosts: { ok: false },
      bots: { ok: true, value: [] },
      triggers: { ok: true, value: [] }
    })
    expect(html).toContain('Could not load hosts')
    expect(html).toContain('>Retry</a>')
    expect(html).not.toContain('<table')
    expect(html).not.toContain('No machines have registered yet.')
  })

  it('renders an explicit empty state when a section has no rows', () => {
    const html = renderHostsPage({
      ...base,
      hosts: { ok: true, value: [] },
      bots: { ok: true, value: [] },
      triggers: { ok: true, value: [] }
    })
    expect(html).toContain('No machines have registered yet.')
    expect(html).not.toContain('<table')
  })

  it('never renders the operator readiness panel for a non-operator', () => {
    const unavailable = { ok: false } as const
    const html = renderOverviewPage({
      ...base,
      operator: false,
      expectedMigration: 13,
      readiness: unavailable,
      hosts: { ok: true, value: [] },
      outcomes: { ok: true, value: [] },
      artifacts: { ok: true, value: { count: 0, totalBytes: 0 } },
      audit: { ok: true, value: [] }
    })
    expect(html).not.toMatch(/readiness/i)
    expect(html).toContain('data-operator="false"')
  })

  it('states the fixed limit on every table page', () => {
    const empty = { ok: true as const, value: [] as never[] }
    const pages = [
      renderConnectorsPage({ ...base, links: empty, installations: empty }),
      renderDeliveriesPage({ ...base, hosts: empty, backlog: empty, outcomes: empty }),
      renderArtifactsPage({
        ...base,
        artifacts: empty,
        summary: { ok: true, value: { count: 0, totalBytes: 0 } },
        publicUrl: 'http://127.0.0.1:8081'
      }),
      renderAuditPage({ ...base, audit: empty })
    ]
    for (const html of pages) expect(html).toMatch(/Showing (the most recent|up to) \d+/)
  })
})
