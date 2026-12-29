import type { Config } from '../config.js'
import type { Queryable } from '../db/pool.js'
import { errorFields, type Logger } from '../logger.js'
import { createGitHubApi, type GitHubApi } from './github-api.js'
import { loadAppBotUserId, storeAppBotUserId } from './github-store.js'

// A failed lookup is cheap to repeat, but not on every webhook; a short negative cache absorbs a
// burst while still recovering without a restart.
export const APP_BOT_NEGATIVE_TTL_MS = 60_000

export type AppBotUserIdResolver = Readonly<{
  resolve(): Promise<string | null>
}>

export type AppBotUserIdResolverDeps = Readonly<{
  db: Queryable
  logger: Logger
  config: Config['github']
  api?: Pick<GitHubApi, 'getAppBotUserId'>
  fetch?: typeof fetch
  now?: () => number
  negativeTtlMs?: number
}>

export function createAppBotUserIdResolver(deps: AppBotUserIdResolverDeps): AppBotUserIdResolver {
  const now = deps.now ?? (() => Date.now())
  const negativeTtlMs = deps.negativeTtlMs ?? APP_BOT_NEGATIVE_TTL_MS
  const api = deps.api ?? createGitHubApi(deps.config, deps.fetch ?? fetch)
  let cached: string | null | undefined
  let retryAt = 0

  return {
    async resolve() {
      const stored = await loadAppBotUserId(deps.db)
      if (stored !== null) {
        cached = stored
        return stored
      }
      if (cached === null && now() < retryAt) {
        return null
      }
      try {
        const resolved = await api.getAppBotUserId(deps.config.appSlug ?? 'kairo-connect')
        await storeAppBotUserId(deps.db, resolved)
        cached = resolved
        retryAt = 0
        return resolved
      } catch (caught) {
        cached = null
        retryAt = now() + negativeTtlMs
        deps.logger.warn('github app bot account unresolved', errorFields(caught))
        return null
      }
    }
  }
}
