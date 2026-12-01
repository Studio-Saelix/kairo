import { expect, it } from 'vitest'
import type { OrcaProfileAuthStatus } from '../../../../shared/orca-profiles/orca-profiles'
import { resolveArtifactsPageState } from './artifacts-page-state'
import { classifyArtifactListResult } from './artifact-list-outcome'

function authStatus(
  overrides: Pick<OrcaProfileAuthStatus, 'state' | 'configured'>
): OrcaProfileAuthStatus {
  return {
    activeProfileId: 'profile-1',
    persistence: 'encrypted',
    ...overrides
  }
}

it('offers sign-in while signed out of a configured build', () => {
  expect(
    resolveArtifactsPageState(authStatus({ state: 'local', configured: true }), false)
  ).toEqual({ kind: 'signed-out', needsReconnect: false, configured: true })
})

it('shows the neutral unavailable state when signed in without an artifacts service', () => {
  expect(
    resolveArtifactsPageState(authStatus({ state: 'connected', configured: true }), true)
  ).toEqual({ kind: 'unavailable' })
})

it('shows artifacts when signed in with an artifacts service', () => {
  expect(
    resolveArtifactsPageState(authStatus({ state: 'connected', configured: true }), false)
  ).toEqual({ kind: 'signed-in' })
})

it('reads an unconfigured artifacts service as unavailable, not as a sign-in problem', () => {
  expect(classifyArtifactListResult('unconfigured')).toBe('service-unavailable')
  expect(classifyArtifactListResult('reconnect-required')).toBe('sign-in-required')
  expect(classifyArtifactListResult('ok')).toBe('ok')
})
