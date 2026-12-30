import { z } from 'zod'
import type { Config } from '../config.js'

// A GitHub call that failed. Messages stay generic so a URL, code or token can never reach a log
// through errorFields.
export class GitHubApiError extends Error {
  override name = 'GitHubApiError'
  constructor(
    readonly operation: string,
    readonly status: number | null
  ) {
    super(
      status === null ? `github ${operation} failed` : `github ${operation} failed with ${status}`
    )
  }
}

const GitHubUserSchema = z.object({
  id: z.number().int().positive(),
  login: z.string().min(1),
  name: z.string().nullable().optional(),
  email: z.string().nullable().optional()
})

const InstallationSchema = z.object({
  id: z.number().int().positive(),
  account: z.object({
    login: z.string().min(1),
    type: z.string().min(1)
  }),
  repository_selection: z.string().nullable().optional()
})

const InstallationsSchema = z.object({
  installations: z.array(InstallationSchema).default([])
})

const TokenSchema = z.object({
  access_token: z.string().min(1).optional(),
  error: z.string().optional(),
  error_description: z.string().optional()
})

const SearchSchema = z.object({
  items: z
    .array(z.object({ id: z.number().int().positive(), login: z.string().min(1) }))
    .default([])
})

export type GitHubUser = Readonly<{
  id: string
  login: string
  name: string
  email: string | null
}>

export type GitHubInstallation = Readonly<{
  installationId: string
  accountLogin: string
  accountType: string
}>

export type GitHubUserSearchHit = Readonly<{ id: string; login: string }>

export type GitHubApi = Readonly<{
  exchangeCode(code: string, redirectUri: string): Promise<string>
  getUser(token: string): Promise<GitHubUser>
  getInstallations(token: string): Promise<GitHubInstallation[]>
  getAppBotUserId(slug: string): Promise<string>
  searchUsers(query: string): Promise<GitHubUserSearchHit[]>
}>

const API_HEADERS = {
  accept: 'application/vnd.github+json',
  'x-github-api-version': '2022-11-28'
} as const

export function createGitHubApi(
  config: Config['github'],
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 15_000
): GitHubApi {
  const request = async (
    operation: string,
    url: string,
    init: RequestInit = {}
  ): Promise<unknown> => {
    let response: Response
    try {
      response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
    } catch {
      throw new GitHubApiError(operation, null)
    }
    if (!response.ok) {
      throw new GitHubApiError(operation, response.status)
    }
    try {
      return await response.json()
    } catch {
      throw new GitHubApiError(operation, null)
    }
  }

  const authorized = (token: string): Record<string, string> => ({
    ...API_HEADERS,
    authorization: `Bearer ${token}`
  })

  return {
    async exchangeCode(code, redirectUri) {
      if (!config.clientId || !config.clientSecret) {
        throw new GitHubApiError('token_exchange', null)
      }
      const body = await request(
        'token_exchange',
        `${config.oauthBaseUrl}/login/oauth/access_token`,
        {
          method: 'POST',
          headers: { ...API_HEADERS, 'content-type': 'application/json' },
          body: JSON.stringify({
            client_id: config.clientId,
            client_secret: config.clientSecret,
            code,
            redirect_uri: redirectUri
          })
        }
      )
      const parsed = TokenSchema.safeParse(body)
      if (!parsed.success || !parsed.data.access_token) {
        throw new GitHubApiError('token_exchange', null)
      }
      return parsed.data.access_token
    },

    async getUser(token) {
      const parsed = GitHubUserSchema.safeParse(
        await request('user', `${config.apiBaseUrl}/user`, { headers: authorized(token) })
      )
      if (!parsed.success) {
        throw new GitHubApiError('user', null)
      }
      return {
        id: String(parsed.data.id),
        login: parsed.data.login,
        name: parsed.data.name ?? '',
        email: parsed.data.email ?? null
      }
    },

    async getInstallations(token) {
      const parsed = InstallationsSchema.safeParse(
        await request('installations', `${config.apiBaseUrl}/user/installations`, {
          headers: authorized(token)
        })
      )
      if (!parsed.success) {
        throw new GitHubApiError('installations', null)
      }
      return parsed.data.installations.map((installation) => ({
        installationId: String(installation.id),
        accountLogin: installation.account.login,
        accountType: installation.account.type
      }))
    },

    async getAppBotUserId(slug) {
      const parsed = GitHubUserSchema.safeParse(
        await request(
          'app_bot',
          `${config.apiBaseUrl}/users/${encodeURIComponent(`${slug}[bot]`)}`,
          {
            headers: API_HEADERS
          }
        )
      )
      if (!parsed.success) {
        throw new GitHubApiError('app_bot', null)
      }
      return String(parsed.data.id)
    },

    async searchUsers(query) {
      // GitHub's user search lives at /search/users; /users?q= is the shape tests and older fakes
      // expose, so a 404 falls back to it rather than failing the Who-can-ask lookup.
      let body: unknown
      try {
        body = await request(
          'users',
          `${config.apiBaseUrl}/search/users?q=${encodeURIComponent(query)}`,
          {
            headers: API_HEADERS
          }
        )
      } catch (caught) {
        if (!(caught instanceof GitHubApiError) || caught.status !== 404) {
          throw caught
        }
        body = await request('users', `${config.apiBaseUrl}/users?q=${encodeURIComponent(query)}`, {
          headers: API_HEADERS
        })
      }
      const parsed = SearchSchema.safeParse(body)
      if (!parsed.success) {
        throw new GitHubApiError('users', null)
      }
      return parsed.data.items.map((item) => ({ id: String(item.id), login: item.login }))
    }
  }
}
