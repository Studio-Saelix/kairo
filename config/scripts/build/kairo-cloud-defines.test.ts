import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'
import { afterEach, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url))
const kairoCloudBuildModule: {
  kairoCloudBuildDefines: (env?: Record<string, string | undefined>) => Record<string, string>
  KAIRO_CLOUD_DEFAULT_ORIGIN: string
} = require('./kairo-cloud-defines.cjs')
const { kairoCloudBuildDefines, KAIRO_CLOUD_DEFAULT_ORIGIN } = kairoCloudBuildModule
const kairoCloudPlugin = require('../../../mobile/scripts/babel-plugin-kairo-cloud-defines.cjs')

const STAGING_API = 'https://staging.kairo.example.test'
const ENV_KEYS = ['KAIRO_CLOUD_CONFIGURED', 'KAIRO_CLOUD_API_URL', 'KAIRO_CLOUD_CONNECTOR_URL']
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]))

function restoreEnv(): void {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = savedEnv[key]
    }
  }
}

afterEach(restoreEnv)

async function bundleForBuild(defines: Record<string, string>): Promise<{
  resolveKairoCloudApiUrl: (env: NodeJS.ProcessEnv, packaged: boolean) => string
  resolveKairoCloudConnectorUrl: (env: NodeJS.ProcessEnv, packaged: boolean) => string
  isKairoCloudSignInPage: (url: string) => boolean
}> {
  const entry = [
    `export { resolveKairoCloudApiUrl, resolveKairoCloudConnectorUrl } from ${JSON.stringify(
      join(repoRoot, 'src/shared/kairo-cloud-policy.ts')
    )}`,
    `export { isKairoCloudSignInPage } from ${JSON.stringify(
      join(repoRoot, 'src/shared/orca-account-server-sign-in.ts')
    )}`
  ].join('\n')
  const built = await esbuild.build({
    stdin: {
      contents: entry,
      loader: 'ts',
      resolveDir: repoRoot,
      sourcefile: 'kairo-cloud-entry.ts'
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    write: false,
    logLevel: 'silent',
    define: defines
  })
  const directory = await mkdtemp(join(tmpdir(), 'kairo-cloud-build-'))
  try {
    const bundlePath = join(directory, 'bundle.mjs')
    await writeFile(bundlePath, built.outputFiles[0].text)
    return await import(/* @vite-ignore */ pathToFileURL(bundlePath).href)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

describe('Kairo Cloud build defines', () => {
  it('resolves the connector from the API origin when only the API is set', () => {
    expect(kairoCloudBuildDefines({ KAIRO_CLOUD_API_URL: STAGING_API })).toMatchObject({
      KAIRO_CLOUD_CONFIGURED_BUILD: 'false',
      KAIRO_CLOUD_API_URL_BUILD: JSON.stringify(STAGING_API),
      KAIRO_CLOUD_CONNECTOR_URL_BUILD: JSON.stringify(STAGING_API),
      KAIRO_CLOUD_TEST_BUILD_OVERRIDE_BUILD: 'false'
    })
  })

  it('keeps an explicit connector and the default origin', () => {
    expect(
      kairoCloudBuildDefines({
        KAIRO_CLOUD_API_URL: STAGING_API,
        KAIRO_CLOUD_CONNECTOR_URL: 'https://connector.kairo.example.test'
      }).KAIRO_CLOUD_CONNECTOR_URL_BUILD
    ).toBe(JSON.stringify('https://connector.kairo.example.test'))
    expect(kairoCloudBuildDefines({})).toMatchObject({
      KAIRO_CLOUD_API_URL_BUILD: JSON.stringify(KAIRO_CLOUD_DEFAULT_ORIGIN),
      KAIRO_CLOUD_CONNECTOR_URL_BUILD: JSON.stringify(KAIRO_CLOUD_DEFAULT_ORIGIN)
    })
    expect(
      kairoCloudBuildDefines({ KAIRO_CLOUD_CONFIGURED: '1' }).KAIRO_CLOUD_CONFIGURED_BUILD
    ).toBe('true')
  })
})

describe('mobile bundles compile the Kairo Cloud origin', () => {
  it('resolves the web sign-in prefix from the mobile web defines', async () => {
    process.env.KAIRO_CLOUD_API_URL = STAGING_API
    const { mobileWebAppBuildOptions } =
      await import('./mobile-web-app/build-mobile-web-app-bundle.mjs')
    const defines: Record<string, string> = mobileWebAppBuildOptions([], [], new Map()).define

    expect(defines.KAIRO_CLOUD_API_URL_BUILD).toBe(JSON.stringify(STAGING_API))
    expect(defines.KAIRO_CLOUD_CONNECTOR_URL_BUILD).toBe(JSON.stringify(STAGING_API))

    const bundle = await bundleForBuild(defines)
    expect(bundle.resolveKairoCloudApiUrl({}, true)).toBe(STAGING_API)
    expect(bundle.resolveKairoCloudConnectorUrl({}, true)).toBe(STAGING_API)
    expect(bundle.isKairoCloudSignInPage(`${STAGING_API}/auth`)).toBe(true)
    expect(bundle.isKairoCloudSignInPage(`${KAIRO_CLOUD_DEFAULT_ORIGIN}/auth`)).toBe(false)
  })

  it('inlines the same literals through the Metro babel plugin', () => {
    const babel: {
      transformSync: (
        code: string,
        options: Record<string, unknown>
      ) => { code?: string | null } | null
    } = require('@babel/core')
    const result = babel.transformSync(
      [
        'export const api = KAIRO_CLOUD_API_URL_BUILD',
        'export const connector = KAIRO_CLOUD_CONNECTOR_URL_BUILD',
        'export const configured = typeof KAIRO_CLOUD_CONFIGURED_BUILD'
      ].join('\n'),
      {
        babelrc: false,
        configFile: false,
        filename: 'kairo-cloud-fixture.ts',
        plugins: [[kairoCloudPlugin, { env: { KAIRO_CLOUD_API_URL: STAGING_API } }]]
      }
    )

    expect(result?.code).toContain(JSON.stringify(STAGING_API))
    expect(result?.code).not.toContain('KAIRO_CLOUD_API_URL_BUILD')
    expect(result?.code).not.toContain('KAIRO_CLOUD_CONNECTOR_URL_BUILD')
  })
})
