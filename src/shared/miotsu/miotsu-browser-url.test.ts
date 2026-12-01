import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  parseDiscoveryManifestJson,
  type SaelixConnectManifest
} from '../saelix-connect/discovery-manifest'
import { resolveMiotsuBrowserUrl, buildMiotsuTokenSettingsUrl } from './miotsu-browser-url'

const MANIFEST_ORIGIN = 'https://miotsu.example.test'

function validManifest(): SaelixConnectManifest {
  const text = readFileSync(
    path.join(
      import.meta.dirname,
      '..',
      'saelix-connect',
      '__fixtures__',
      'valid',
      'discovery-manifest.json'
    ),
    'utf8'
  )
  const result = parseDiscoveryManifestJson(text, { manifestOrigin: MANIFEST_ORIGIN })
  if (!result.ok) {
    throw new Error(JSON.stringify(result.failures))
  }
  return result.manifest
}

describe('miotsu browser URL derivation', () => {
  it('derives an issue URL from the identifiers template', () => {
    expect(
      resolveMiotsuBrowserUrl({
        manifest: validManifest(),
        target: { kind: 'issue', projectKey: 'MKT', teamRef: 'acme', identifier: 'MKT-42' }
      })
    ).toEqual({
      ok: true,
      url: 'https://miotsu.example.test/acme/issue/MKT-42',
      source: 'template',
      ignoredServerUrl: false
    })
  })

  it('derives a project URL from the project template', () => {
    expect(
      resolveMiotsuBrowserUrl({
        manifest: validManifest(),
        target: { kind: 'project', projectKey: 'MKT', teamRef: 'acme' }
      })
    ).toMatchObject({ ok: true, url: 'https://miotsu.example.test/acme/MKT' })
  })

  it('appends the comment fragment to a derived issue URL', () => {
    expect(
      resolveMiotsuBrowserUrl({
        manifest: validManifest(),
        target: {
          kind: 'comment',
          projectKey: 'MKT',
          teamRef: 'acme',
          identifier: 'MKT-42',
          commentId: '77'
        }
      })
    ).toMatchObject({
      ok: true,
      url: 'https://miotsu.example.test/acme/issue/MKT-42#comment-77'
    })
  })

  it('ignores a cross-origin server webUrl and derives from the template', () => {
    expect(
      resolveMiotsuBrowserUrl({
        manifest: validManifest(),
        target: { kind: 'issue', projectKey: 'MKT', teamRef: 'acme', identifier: 'MKT-42' },
        serverWebUrl: 'https://attacker.example/acme/issue/MKT-42'
      })
    ).toEqual({
      ok: true,
      url: 'https://miotsu.example.test/acme/issue/MKT-42',
      source: 'template',
      ignoredServerUrl: true
    })
  })

  it('ignores a non-HTTPS server webUrl even on the right host', () => {
    expect(
      resolveMiotsuBrowserUrl({
        manifest: validManifest(),
        target: { kind: 'issue', projectKey: 'MKT', teamRef: 'acme', identifier: 'MKT-42' },
        serverWebUrl: 'http://miotsu.example.test/acme/issue/MKT-42'
      })
    ).toMatchObject({ ok: true, source: 'template', ignoredServerUrl: true })
  })

  it('ignores a same-origin server webUrl that carries a query and derives from the template', () => {
    expect(
      resolveMiotsuBrowserUrl({
        manifest: validManifest(),
        target: { kind: 'issue', projectKey: 'MKT', teamRef: 'acme', identifier: 'MKT-42' },
        serverWebUrl: 'https://miotsu.example.test/login?next=https://evil.example'
      })
    ).toEqual({
      ok: true,
      url: 'https://miotsu.example.test/acme/issue/MKT-42',
      source: 'template',
      ignoredServerUrl: true
    })
  })

  it('uses a server webUrl that is HTTPS on the web origin', () => {
    expect(
      resolveMiotsuBrowserUrl({
        manifest: validManifest(),
        target: { kind: 'issue', projectKey: 'MKT', teamRef: 'acme', identifier: 'MKT-42' },
        serverWebUrl: 'https://miotsu.example.test/acme/issue/MKT-42'
      })
    ).toEqual({
      ok: true,
      url: 'https://miotsu.example.test/acme/issue/MKT-42',
      source: 'server',
      ignoredServerUrl: false
    })
  })

  it('fails when neither the template nor a trusted server URL exists', () => {
    const manifest = validManifest()
    delete manifest.identifiers
    expect(
      resolveMiotsuBrowserUrl({
        manifest,
        target: { kind: 'issue', projectKey: 'MKT', identifier: 'MKT-42' },
        serverWebUrl: 'https://attacker.example/acme/issue/MKT-42'
      }).ok
    ).toBe(false)
  })
})

describe('miotsu token settings link', () => {
  it('points at the token page on the manifest web origin', () => {
    expect(
      buildMiotsuTokenSettingsUrl({
        webBaseUrl: 'https://miotsu.example.test',
        webOrigin: 'https://miotsu.example.test'
      })
    ).toBe('https://miotsu.example.test/settings/integrations/tokens')
  })

  it('keeps a web base path prefix', () => {
    expect(
      buildMiotsuTokenSettingsUrl({
        webBaseUrl: 'https://miotsu.example.test/app',
        webOrigin: 'https://miotsu.example.test'
      })
    ).toBe('https://miotsu.example.test/app/settings/integrations/tokens')
  })

  it('refuses HTTP, userinfo, a query and a cross-origin base', () => {
    expect(
      buildMiotsuTokenSettingsUrl({
        webBaseUrl: 'http://miotsu.example.test',
        webOrigin: 'http://miotsu.example.test'
      })
    ).toBeNull()
    expect(
      buildMiotsuTokenSettingsUrl({
        webBaseUrl: 'https://user:secret@miotsu.example.test',
        webOrigin: 'https://miotsu.example.test'
      })
    ).toBeNull()
    expect(
      buildMiotsuTokenSettingsUrl({
        webBaseUrl: 'https://miotsu.example.test/?token=secret',
        webOrigin: 'https://miotsu.example.test'
      })
    ).toBeNull()
    expect(
      buildMiotsuTokenSettingsUrl({
        webBaseUrl: 'https://attacker.example',
        webOrigin: 'https://miotsu.example.test'
      })
    ).toBeNull()
  })
})
