import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  KAIRO_CLOUD_CONFIGURED,
  KAIRO_CLOUD_DEFAULT_ORIGIN,
  KAIRO_CLOUD_UNAVAILABLE_MESSAGE,
  resolveKairoCloudApiUrl,
  resolveKairoCloudConnectorUrl
} from './kairo-cloud-policy'
import {
  ORCA_HOSTED_CLOUD_CONFIGURED,
  ORCA_HOSTED_CLOUD_UNAVAILABLE_MESSAGE
} from './orca-cloud-policy'
import { isKairoCloudSignInPage, isOrcaCloudSignInPage } from './orca-account-server-sign-in'
import { getOrcaCloudAuthConfig } from '../main/orca-profiles/cloud-auth/profile-cloud-auth-config'
import { runSkillCloudOperation } from '../main/skills/cloud/skill-cloud-auth'
import { resolvePushGatewayOrigin } from '../main/runtime/push/push-gateway-origin'
import { installRelayHost } from '../main/runtime/mobile-cloud-relay/relay-host-install'
import { initializeTeamCapabilities } from '../main/orca-profiles/cloud-auth/initialize-team-capabilities'
import { getActiveTeamCapabilities } from '../main/orca-profiles/cloud-auth/active-team-capabilities'
import {
  APPLICATION_TELEMETRY_CONFIGURED,
  REMOTE_DIAGNOSTICS_CONFIGURED
} from './observability/application-observability-policy'
import { APPLICATION_FEEDBACK_CONFIGURED } from './application-external-services-policy'
import { APPLICATION_UPDATES_CONFIGURED } from './updater/application-updates-capability'
import { createDefaultLocalOrcaProfile } from './orca-profiles/orca-profiles'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from './orca-profiles/orca-cloud-team-policy'
import type { OrcaProfileAuthStatus, OrcaProfileSummary } from './orca-profiles/orca-profiles'
import type * as KairoCloudPolicy from './kairo-cloud-policy'
import type * as ProfileCloudAuthConfig from '../main/orca-profiles/cloud-auth/profile-cloud-auth-config'
import type * as ConnectorOrigin from '../main/connector-cloud/connector-origin'
import type * as ActiveTeamCapabilities from '../main/orca-profiles/cloud-auth/active-team-capabilities'
import type * as OrcaCloudTeamPolicy from './orca-profiles/orca-cloud-team-policy'

type BuildOverrides = {
  configured?: boolean
  apiUrl?: string
  connectorUrl?: string
}

function setBuild(build: BuildOverrides): void {
  globalThis.__KAIRO_CLOUD_BUILD__ = build
}

function clearBuild(): void {
  globalThis.__KAIRO_CLOUD_BUILD__ = undefined
}

async function loadWithKairoCloud(): Promise<{
  policy: typeof KairoCloudPolicy
  auth: typeof ProfileCloudAuthConfig
  connector: typeof ConnectorOrigin
  activeTeam: typeof ActiveTeamCapabilities
  teamPolicy: typeof OrcaCloudTeamPolicy
}> {
  setBuild({ configured: true })
  vi.resetModules()
  const [policy, auth, connector, activeTeam, teamPolicy] = await Promise.all([
    import('./kairo-cloud-policy'),
    import('../main/orca-profiles/cloud-auth/profile-cloud-auth-config'),
    import('../main/connector-cloud/connector-origin'),
    import('../main/orca-profiles/cloud-auth/active-team-capabilities'),
    import('./orca-profiles/orca-cloud-team-policy')
  ])
  return { policy, auth, connector, activeTeam, teamPolicy }
}

afterEach(() => {
  clearBuild()
  vi.restoreAllMocks()
  vi.resetModules()
  installFakeAppEnvironment()
})

describe('Kairo Cloud endpoint resolution', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })

  it('defaults the API and connector to the one compiled origin', () => {
    expect(resolveKairoCloudApiUrl({}, false)).toBe(KAIRO_CLOUD_DEFAULT_ORIGIN)
    expect(resolveKairoCloudConnectorUrl({}, false)).toBe(KAIRO_CLOUD_DEFAULT_ORIGIN)
    expect(resolveKairoCloudApiUrl({}, true)).toBe(KAIRO_CLOUD_DEFAULT_ORIGIN)
    expect(resolveKairoCloudConnectorUrl({}, true)).toBe(KAIRO_CLOUD_DEFAULT_ORIGIN)
  })

  it.each([
    {
      name: 'https overrides in unpackaged builds',
      env: {
        KAIRO_CLOUD_API_URL: 'https://staging.kairo.example.test',
        KAIRO_CLOUD_CONNECTOR_URL: 'https://connector.kairo.example.test'
      },
      api: 'https://staging.kairo.example.test',
      connector: 'https://connector.kairo.example.test'
    },
    {
      name: 'loopback http in unpackaged builds',
      env: {
        KAIRO_CLOUD_API_URL: 'http://127.0.0.1:8787',
        KAIRO_CLOUD_CONNECTOR_URL: 'http://localhost:8788'
      },
      api: 'http://127.0.0.1:8787',
      connector: 'http://localhost:8788'
    },
    {
      name: 'rejects non-https, non-loopback overrides',
      env: {
        KAIRO_CLOUD_API_URL: 'http://kairo.example.test',
        KAIRO_CLOUD_CONNECTOR_URL: 'ftp://connector.kairo.example.test'
      },
      api: KAIRO_CLOUD_DEFAULT_ORIGIN,
      connector: KAIRO_CLOUD_DEFAULT_ORIGIN
    },
    {
      name: 'rejects credential-bearing overrides',
      env: {
        KAIRO_CLOUD_API_URL: 'https://user:pass@staging.kairo.example.test',
        KAIRO_CLOUD_CONNECTOR_URL: 'https://user:pass@connector.kairo.example.test'
      },
      api: KAIRO_CLOUD_DEFAULT_ORIGIN,
      connector: KAIRO_CLOUD_DEFAULT_ORIGIN
    },
    {
      name: 'ignores Kairo endpoint variables',
      env: {
        ORCA_CLOUD_API_URL: 'https://orca.example.test',
        ORCA_CONNECTOR_URL: 'https://connector.orca.example.test'
      },
      api: KAIRO_CLOUD_DEFAULT_ORIGIN,
      connector: KAIRO_CLOUD_DEFAULT_ORIGIN
    }
  ])('$name', ({ env, api, connector }) => {
    expect(resolveKairoCloudApiUrl(env, false)).toBe(api)
    expect(resolveKairoCloudConnectorUrl(env, false)).toBe(connector)
  })

  it.each([
    {
      name: 'https overrides',
      env: {
        KAIRO_CLOUD_API_URL: 'https://staging.kairo.example.test',
        KAIRO_CLOUD_CONNECTOR_URL: 'https://connector.kairo.example.test'
      }
    },
    {
      name: 'loopback http overrides',
      env: {
        KAIRO_CLOUD_API_URL: 'http://127.0.0.1:8787',
        KAIRO_CLOUD_CONNECTOR_URL: 'http://localhost:8788'
      }
    },
    {
      name: 'Kairo endpoint variables',
      env: {
        ORCA_CLOUD_API_URL: 'https://orca.example.test',
        ORCA_CONNECTOR_URL: 'https://connector.orca.example.test'
      }
    }
  ])('packaged builds ignore $name', ({ env }) => {
    expect(resolveKairoCloudApiUrl(env, true)).toBe(KAIRO_CLOUD_DEFAULT_ORIGIN)
    expect(resolveKairoCloudConnectorUrl(env, true)).toBe(KAIRO_CLOUD_DEFAULT_ORIGIN)
  })

  it('packaged builds return the compiled endpoint and unpackaged builds may override it', async () => {
    setBuild({
      apiUrl: 'https://build.kairo.example.test',
      connectorUrl: 'https://build-connector.kairo.example.test'
    })
    const policy = await import('./kairo-cloud-policy')

    expect(
      policy.resolveKairoCloudApiUrl(
        { KAIRO_CLOUD_API_URL: 'https://env.kairo.example.test' },
        true
      )
    ).toBe('https://build.kairo.example.test')
    expect(
      policy.resolveKairoCloudConnectorUrl(
        { KAIRO_CLOUD_CONNECTOR_URL: 'https://env-connector.kairo.example.test' },
        true
      )
    ).toBe('https://build-connector.kairo.example.test')
    expect(
      policy.resolveKairoCloudApiUrl(
        { KAIRO_CLOUD_API_URL: 'https://env.kairo.example.test' },
        false
      )
    ).toBe('https://env.kairo.example.test')
  })

  it('keeps the connector on the compiled API origin unless it has its own', async () => {
    setBuild({ apiUrl: 'https://build.kairo.example.test' })
    const policy = await import('./kairo-cloud-policy')

    expect(policy.resolveKairoCloudConnectorUrl({}, true)).toBe('https://build.kairo.example.test')
  })

  it('normalises a compiled connector URL down to its origin', async () => {
    setBuild({
      apiUrl: 'https://build.kairo.example.test',
      connectorUrl: 'https://build-connector.kairo.example.test/connector?x=1'
    })
    const policy = await import('./kairo-cloud-policy')

    expect(policy.resolveKairoCloudConnectorUrl({}, true)).toBe('https://build.kairo.example.test')
  })

  it('fails an invalid development override closed to the compiled endpoint and warns once', async () => {
    setBuild({
      apiUrl: 'https://build.kairo.example.test',
      connectorUrl: 'https://build-connector.kairo.example.test'
    })
    const policy = await import('./kairo-cloud-policy')
    const warn = vi.mocked(console.warn)

    expect(
      policy.resolveKairoCloudApiUrl(
        { KAIRO_CLOUD_API_URL: 'http://build.kairo.example.test' },
        false
      )
    ).toBe('https://build.kairo.example.test')
    expect(
      policy.resolveKairoCloudConnectorUrl(
        { KAIRO_CLOUD_CONNECTOR_URL: 'https://build-connector.kairo.example.test/path' },
        false
      )
    ).toBe('https://build-connector.kairo.example.test')
    expect(warn).toHaveBeenCalledTimes(2)
  })
})

describe('Kairo Cloud auth config', () => {
  it('enables the Kairo dev-auth seam only for an unpackaged development build', async () => {
    const { auth } = await loadWithKairoCloud()

    expect(
      auth.isOrcaCloudDevAuthEnabled({ NODE_ENV: 'development', KAIRO_CLOUD_DEV_AUTH: '1' }, false)
    ).toBe(true)
    expect(
      auth.isOrcaCloudDevAuthEnabled({ NODE_ENV: 'production', KAIRO_CLOUD_DEV_AUTH: '1' }, false)
    ).toBe(false)
    expect(
      auth.isOrcaCloudDevAuthEnabled({ NODE_ENV: 'development', KAIRO_CLOUD_DEV_AUTH: '1' }, true)
    ).toBe(false)
    expect(auth.isOrcaCloudDevAuthEnabled({ NODE_ENV: 'development' }, false)).toBe(false)
  })

  it('derives the desktop config from the Kairo API origin when the policy is on', async () => {
    const { policy, auth } = await loadWithKairoCloud()
    expect(policy.KAIRO_CLOUD_CONFIGURED).toBe(true)

    const state = auth.getOrcaCloudAuthConfig(
      { KAIRO_CLOUD_API_URL: 'https://staging.kairo.example.test' },
      false
    )
    expect(state.configured).toBe(true)
    if (!state.configured) {
      throw new Error('expected the Kairo policy to configure cloud auth')
    }
    expect(state.config).toEqual({
      apiBaseUrl: 'https://staging.kairo.example.test',
      authorizeEndpoint: 'https://staging.kairo.example.test/v1/desktop/auth/authorize',
      sessionEndpoint: 'https://staging.kairo.example.test/v1/desktop/auth/session',
      refreshEndpoint: 'https://staging.kairo.example.test/v1/desktop/auth/refresh',
      capabilitiesEndpoint: 'https://staging.kairo.example.test/v1/desktop/auth/capabilities',
      profileEndpoint: 'https://staging.kairo.example.test/v1/desktop/auth/profile',
      orgEndpoint: 'https://staging.kairo.example.test/v1/desktop/auth/org',
      logoutEndpoint: 'https://staging.kairo.example.test/v1/desktop/auth/logout',
      relayTokenEndpoint: 'https://staging.kairo.example.test/v1/desktop/auth/relay-token',
      connectorTokenEndpoint: 'https://staging.kairo.example.test/v1/desktop/auth/connector-token',
      relayDirectorUrl: 'https://staging.kairo.example.test',
      clientId: 'orca-desktop',
      scope: 'openid profile email offline_access'
    })
  })

  it('keeps the compiled endpoint in packaged builds', async () => {
    const { auth } = await loadWithKairoCloud()

    const state = auth.getOrcaCloudAuthConfig(
      {
        KAIRO_CLOUD_API_URL: 'https://phish.example.test',
        ORCA_CLOUD_API_URL: 'https://orca.example.test'
      },
      true
    )
    expect(state.configured).toBe(true)
    if (!state.configured) {
      throw new Error('expected the Kairo policy to configure cloud auth')
    }
    expect(state.config.apiBaseUrl).toBe(KAIRO_CLOUD_DEFAULT_ORIGIN)
    expect(state.config.authorizeEndpoint).toBe(
      `${KAIRO_CLOUD_DEFAULT_ORIGIN}/v1/desktop/auth/authorize`
    )
  })

  it('stays unconfigured with the existing message while the Kairo policy is off', () => {
    expect(KAIRO_CLOUD_CONFIGURED).toBe(false)
    expect(
      getOrcaCloudAuthConfig({ ORCA_CLOUD_API_URL: 'https://orca.example.test' }, false)
    ).toEqual({ configured: false, setupMessage: ORCA_HOSTED_CLOUD_UNAVAILABLE_MESSAGE })
  })

  it('prefers the Kairo connector origin when the policy is on', async () => {
    const { policy, connector } = await loadWithKairoCloud()
    expect(policy.KAIRO_CLOUD_CONFIGURED).toBe(true)
    expect(
      connector.resolveConnectorOrigin(
        {
          KAIRO_CLOUD_CONNECTOR_URL: 'https://connector.kairo.example.test',
          ORCA_CONNECTOR_URL: 'https://connector.orca.example.test'
        },
        false
      )
    ).toBe('https://connector.kairo.example.test')
    expect(
      connector.resolveConnectorOrigin(
        { ORCA_CONNECTOR_URL: 'https://connector.orca.example.test' },
        true
      )
    ).toBe(KAIRO_CLOUD_DEFAULT_ORIGIN)
  })
})

describe('Kairo-only features stay gated when the Kairo policy is on', () => {
  it('never flips ORCA_HOSTED_CLOUD_CONFIGURED or its readers', async () => {
    const { policy } = await loadWithKairoCloud()
    expect(policy.KAIRO_CLOUD_CONFIGURED).toBe(true)
    expect(ORCA_HOSTED_CLOUD_CONFIGURED).toBe(false)

    // Artifact auth overrides and the skill cloud gate now follow the Kairo policy, not Kairo's;
    // artifact-cloud-wire.test.ts re-imports that module under a configured build to prove it.
    await expect(
      runSkillCloudOperation({
        userDataPath: '/tmp/kairo-cloud-policy-test',
        options: {},
        operation: async () => 'sent'
      })
    ).resolves.toEqual({
      status: 'unconfigured',
      message: KAIRO_CLOUD_UNAVAILABLE_MESSAGE
    })
    expect(
      resolvePushGatewayOrigin({ ORCA_PUSH_GATEWAY_URL: 'https://push.orca.test' }, false)
    ).toBeNull()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the disabled gate returns before reading these options.
    const relay = installRelayHost({} as never)
    expect(() => relay.accountChanged()).not.toThrow()

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the disabled gate finishes before reading profile fields.
    const profile = { id: 'profile' } as OrcaProfileSummary
    await initializeTeamCapabilities('/tmp/kairo-cloud-policy-test', profile)
    expect(getActiveTeamCapabilities()).toBeUndefined()
  })

  it('leaves telemetry, diagnostics, feedback and updates off', () => {
    expect(APPLICATION_TELEMETRY_CONFIGURED).toBe(false)
    expect(REMOTE_DIAGNOSTICS_CONFIGURED).toBe(false)
    expect(APPLICATION_FEEDBACK_CONFIGURED).toBe(false)
    expect(APPLICATION_UPDATES_CONFIGURED).toBe(false)
  })

  it('never arms a Kairo team policy from a capability refresh while the Kairo policy is on', async () => {
    const { activeTeam, teamPolicy } = await loadWithKairoCloud()
    const cloud = {
      userId: 'user_a',
      cloudProfileId: 'cloud_a',
      email: 'a@example.test',
      linkedAt: 1
    }
    const profile = { ...createDefaultLocalOrcaProfile(1), cloud }
    const capabilities = {
      flags: { team_settings: true, 'relay.use': false },
      teamPolicy: { orgIds: ['org_a'] },
      refreshedAt: 2
    }
    const finish = activeTeam.initializeActiveTeamProfile('/tmp/kairo-cloud-policy-test', profile)
    finish({
      accessToken: 'access',
      refreshToken: 'refresh',
      expiresAt: 2,
      identity: cloud,
      capabilities
    })

    expect(activeTeam.getActiveTeamCapabilities()).toBeUndefined()
    expect(activeTeam.isTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.mobileRelay)).toBe(false)

    const auth = {
      activeProfileId: profile.id,
      configured: true,
      state: 'connected',
      persistence: 'encrypted',
      cloud,
      capabilities
    } satisfies OrcaProfileAuthStatus
    expect(teamPolicy.getOrcaCloudTeamCapabilities(auth)).toBeUndefined()
    expect(
      teamPolicy.isOrcaCloudTeamFeatureBlocked(auth, ORCA_CLOUD_TEAM_POLICY_FLAGS.mobileRelay)
    ).toBe(false)
  })
})

describe('Kairo Cloud sign-in page check', () => {
  it('accepts both cloud origins and nothing else', () => {
    expect(isOrcaCloudSignInPage('https://login.onorca.dev/auth')).toBe(true)
    expect(isOrcaCloudSignInPage(`${KAIRO_CLOUD_DEFAULT_ORIGIN}/auth`)).toBe(false)
    expect(isKairoCloudSignInPage(`${KAIRO_CLOUD_DEFAULT_ORIGIN}/auth`)).toBe(true)
    expect(isKairoCloudSignInPage('https://login.onorca.dev/auth')).toBe(false)

    for (const url of [
      'https://evil.example.test/auth',
      'http://login.onorca.dev/auth',
      'http://kairo.saelix.com/auth',
      'https://login.onorca.dev.evil.test/auth',
      'https://kairo.saelix.com.evil.test/auth'
    ]) {
      expect(isOrcaCloudSignInPage(url)).toBe(false)
      expect(isKairoCloudSignInPage(url)).toBe(false)
    }
  })
})
