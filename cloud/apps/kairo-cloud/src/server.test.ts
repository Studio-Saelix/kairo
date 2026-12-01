import { describe, expect, it } from 'vitest'
import type { Queryable } from './db/pool.js'
import { createLogger } from './logger.js'
import { createApp } from './server.js'

function appWith(db: Queryable, lines: string[] = []) {
  const logger = createLogger('info', (line) => lines.push(line))
  return createApp({ version: '1.2.3', db, expectedMigration: 1, logger })
}

const migratedTo = (version: number): Queryable => ({
  query: async () => ({ rows: [{ version }] })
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
    expect(await response.json()).toEqual({ status: 'ok', version: '1.2.3' })
  })

  it('/readyz is 503 when the database is down', async () => {
    const response = await appWith(unreachable).request('/readyz')
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({
      status: 'not_ready',
      db: 'down',
      reason: 'database_unavailable',
      migrations: { current: null, expected: 1 }
    })
  })

  it('/readyz is 503 until the database reaches the expected migration', async () => {
    const response = await appWith(migratedTo(0)).request('/readyz')
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ db: 'up', reason: 'migrations_pending' })
  })

  it('/readyz is 200 when the database matches the build', async () => {
    const response = await appWith(migratedTo(1)).request('/readyz')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      status: 'ready',
      db: 'up',
      migrations: { current: 1, expected: 1 }
    })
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
