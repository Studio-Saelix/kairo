import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('returns 404 for private monitoring paths on both public Caddy sites', () => {
  const config = readFileSync(new URL('../../Caddyfile', import.meta.url), 'utf8')
  expect(config).toMatch(
    /^\(deny_monitoring\)\s*\{\s*@monitoring\s*\{\s*path \/status \/status\/\* \/metrics \/metrics\/\*\s*}\s*handle @monitoring\s*\{\s*respond 404\s*}\s*}/m
  )
  for (const origin of ['{$KAIRO_CLOUD_HOST}', '{$KAIRO_ARTIFACTS_HOST}']) {
    const site = config.split(`${origin} {`)[1]?.split(/^}/m)[0] ?? ''
    expect(site).toMatch(/^\s*import deny_monitoring\s*$/m)
  }
})
