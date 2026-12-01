import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getProviderRuntimeContextKey } from '@/runtime/hosts/observations/provider-runtime-context'
import { useAppStore } from '@/store/index'
import type { MiotsuConnectionStatus } from '../../../../../shared/miotsu/miotsu-credential-types'
import { MiotsuIntegrationCard } from './miotsu-integration-card'

const CONNECTION: MiotsuConnectionStatus = {
  installationId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
  apiOrigin: 'https://miotsu.example.com',
  account: 'work',
  application: { id: 'miotsu', name: 'Miotsu', version: '0.1.0' },
  apiBaseUrl: 'https://miotsu.example.com/api/integrations/saelix-connect/v1',
  webOrigin: 'https://miotsu.example.com',
  webBaseUrl: 'https://miotsu.example.com',
  level: 2,
  scopes: ['project:read'],
  tokenPrefix: 'sct_0123…',
  expiresAt: '2027-03-01T00:00:00.000Z',
  connectedAt: '2026-12-01T09:00:00.000Z',
  lastVerifiedAt: '2026-12-01T09:05:00.000Z',
  credentialPresent: true
}

const connectedStore = {
  miotsuConnections: [CONNECTION],
  miotsuCredentialProtection: { kind: 'os-keychain' as const },
  miotsuStatusChecked: true,
  miotsuStatusError: null
}

function pinStatusContextKey(): void {
  useAppStore.setState({
    miotsuStatusContextKey: getProviderRuntimeContextKey(useAppStore.getState().settings)
  })
}

export const connected = defineFixture({
  width: 760,
  store: connectedStore,
  setup: pinStatusContextKey,
  render: () => <MiotsuIntegrationCard />
})

export const keychainUnavailable = defineFixture({
  width: 760,
  store: {
    ...connectedStore,
    miotsuConnections: [],
    miotsuCredentialProtection: {
      kind: 'unavailable',
      code: 'keychain_unavailable',
      reason: 'the OS keychain is unavailable on this host.'
    }
  },
  setup: pinStatusContextKey,
  render: () => <MiotsuIntegrationCard />
})
