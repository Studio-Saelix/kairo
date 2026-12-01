import { describe, expect, it } from 'vitest'
import type { Queryable } from './db/pool.js'
import { createLogger } from './logger.js'
import { createApp } from './server.js'

function appWith(db: Queryable, lines: string[] = []) {
  const logger = createLogger('info', (line) => lines.push(line))
  return createApp({ version: '1.2.3', db, expectedMigration: 1, logger })
}

const migratedTo = (version: number): Queryable => ({
  query: async (sql: string) =>
    sql.includes('unnest') ? { rows: [] } : { rows: [{ version }] }
})

const missingTable = (name: string): Queryable => ({
  query: async (sql: string) =>
    sql.includes('unnest') ? { rows: [{ name }] } : { rows: [{ version: 1 }] }
})

const unreachable: Queryable = {
  query: async () => {
    throw Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:5432'), { code: 'ECONNREFUSED' })
  }
}

describe('health surface', () => {
  it('/healthz answers without touching the database', async () => {
    const response = await appWith(unreachable).request('/healthz')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok' })
  })

  it('/readyz is 503 when the database is down', async () => {
    const response = await appWith(unreachable).request('/readyz')
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ ready: false })
  })

  it('/readyz is 503 until the database reaches the expected migration', async () => {
    const response = await appWith(migratedTo(0)).request('/readyz')
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ ready: false })
  })

  it('/readyz logs the reason and both migration versions, but not in the response', async () => {
    const lines: string[] = []
    const response = await appWith(migratedTo(0), lines).request('/readyz')
    expect(await response.text()).not.toContain('migrations_pending')
    const entry = lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((line) => line.msg === 'readiness failed')
    expect(entry).toMatchObject({ reason: 'migrations_pending', current: 0, expected: 1 })
  })

  it('/readyz is 503 and logs missing tables when the ledger matches', async () => {
    const lines: string[] = []
    const response = await appWith(missingTable('host_keys'), lines).request('/readyz')
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ ready: false })
    const entry = lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((line) => line.msg === 'readiness failed')
    expect(entry).toMatchObject({ reason: 'schema_incomplete', missingTables: ['host_keys'] })
  })

  it('/readyz is 200 when the database matches the build', async () => {
    const response = await appWith(migratedTo(1)).request('/readyz')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ready: true })
  })

  it('answers unknown routes, including /v1, with a not_found body', async () => {
    const response = await appWith(migratedTo(1)).request('/v1/connector/hello', { method: 'PUT' })
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'not_found' })
  })

  it('logs requests without header values or query strings', async () => {
    const lines: string[] = []
    await appWith(migratedTo(1), lines).request('/oauth/callback?code=abc', {
      headers: { authorization: 'Bearer token-value', cookie: 'sid=cookie-value' }
    })
    const entry = JSON.parse(lines.at(-1) ?? '{}') as Record<string, unknown>
    expect(entry).toMatchObject({
      msg: 'request',
      method: 'GET',
      path: '/oauth/callback',
      status: 404,
      authorization: 'present'
    })
    expect(typeof entry.requestId).toBe('string')
    expect(lines.join('\n')).not.toMatch(/token-value|cookie-value|code=abc/)
  })
})
