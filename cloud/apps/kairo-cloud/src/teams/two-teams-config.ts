import { parseConfig } from '../config.js'

export const ORIGIN = 'https://cloud.test'
export const ARTIFACTS_ORIGIN = 'https://pages.test'

export const twoTeamsConfig = (databaseUrl: string, material: string, sealedWith: string) =>
  parseConfig({
    PUBLIC_BASE_URL: ORIGIN,
    KAIRO_ARTIFACTS_PUBLIC_URL: ARTIFACTS_ORIGIN,
    DATABASE_URL: databaseUrl,
    SESSION_SIGNING_KEY: material,
    SESSION_SIGNING_KEY_ID: 'test-1',
    TOKEN_ENCRYPTION_KEY: sealedWith,
    AUTH_ORG_ID: 'org-configured',
    AUTH_ORG_NAME: 'Configured',
    GITHUB_APP_ID: '123456',
    GITHUB_APP_SLUG: 'kairo-test',
    GITHUB_CLIENT_ID: 'client-id',
    GITHUB_CLIENT_SECRET: 'client-secret',
    // Nothing listens here: no test may reach GitHub.
    GITHUB_API_BASE_URL: 'http://127.0.0.1:9',
    GITHUB_OAUTH_BASE_URL: 'http://127.0.0.1:9'
  })
