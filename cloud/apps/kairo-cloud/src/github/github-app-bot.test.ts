import { describe, expect, it, vi } from 'vitest'
import type { Config } from '../config.js'
import type { Queryable } from '../db/pool.js'
import type { Logger } from '../logger.js'
import { createAppBotUserIdResolver } from './github-app-bot.js'

const logger: Logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }

const config = {
  appId: '1',
  appSlug: 'kairo-connect',
  clientId: null,
  clientSecret: null,
  privateKey: null,
  webhookSecret: null,
  apiBaseUrl: 'https://api.github.test',
  oauthBaseUrl: 'https://github.test'
} as unknown as Config['github']

function fakeDb(initial: string | null): { db: Queryable; stored(): string | null } {
  let value = initial
  const db = {
    async query(sql: string, values?: readonly unknown[]) {
      if (sql.includes('SELECT app_bot_user_id')) {
        return { rows: [{ app_bot_user_id: value }] }
      }
      if (sql.includes('INSERT INTO github_app_settings')) {
        value = String(values?.[0])
        return { rows: [] }
      }
      throw new Error(`unexpected query: ${sql}`)
    }
  } as unknown as Queryable
  return { db, stored: () => value }
}

describe('App bot id resolver', () => {
  it('resolves once from the App and stores it for the ingest path', async () => {
    const { db, stored } = fakeDb(null)
    const getAppBotUserId = vi.fn(async () => '7001')
    const resolver = createAppBotUserIdResolver({
      db,
      logger,
      config,
      api: { getAppBotUserId }
    })

    await expect(resolver.resolve()).resolves.toBe('7001')
    expect(stored()).toBe('7001')
    await expect(resolver.resolve()).resolves.toBe('7001')
    expect(getAppBotUserId).toHaveBeenCalledTimes(1)
  })

  it('caches a failure briefly, then retries', async () => {
    const { db } = fakeDb(null)
    let now = 1_000
    const getAppBotUserId = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('github down'))
      .mockResolvedValueOnce('7001')
    const resolver = createAppBotUserIdResolver({
      db,
      logger,
      config,
      api: { getAppBotUserId },
      now: () => now,
      negativeTtlMs: 60_000
    })

    await expect(resolver.resolve()).resolves.toBeNull()
    await expect(resolver.resolve()).resolves.toBeNull()
    expect(getAppBotUserId).toHaveBeenCalledTimes(1)

    now += 60_001
    await expect(resolver.resolve()).resolves.toBe('7001')
    expect(getAppBotUserId).toHaveBeenCalledTimes(2)
  })
})
