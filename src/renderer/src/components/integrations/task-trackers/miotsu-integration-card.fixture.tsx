import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { MiotsuConnectionStatus } from '../../../../../shared/miotsu/miotsu-credential-types'
import { translate } from '@/i18n/i18n'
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
  projectIds: [],
  capabilities: [
    { name: 'projects.read', version: 1 },
    { name: 'issues.read', version: 1 },
    { name: 'issues.list', version: 1 },
    { name: 'comments.read', version: 1 }
  ],
  planningProfilePresent: true,
  executionProfilePresent: false,
  executionProfileVersion: null,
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
  miotsuStatusContextKey: 'local',
  miotsuStatusError: null,
  miotsuPushContextKey: 'local',
  miotsuPushStatus: {
    deliveryId: 'kairo-6f1c0d7e-6f3a-4b0e-9d0a-6f1c0d7e6f3a',
    displayName: 'Studio',
    state: 'connected' as const,
    connection: {
      installationId: CONNECTION.installationId,
      apiOrigin: CONNECTION.apiOrigin,
      account: CONNECTION.account
    },
    message: null,
    cursor: 'c-01J0EXAMPLE',
    lastEventAt: '2026-12-04T09:00:00.000Z',
    lastRegisteredAt: '2026-12-04T08:00:00.000Z',
    received: []
  }
}

const hostTarget = { kind: 'local' as const }

export const connected = defineFixture({
  width: 760,
  store: connectedStore,
  render: () => <MiotsuIntegrationCard hostTarget={hostTarget} />
})

/** The same connected card before K2: no delivery health line. */
export const connectedBefore = defineFixture({
  width: 760,
  store: { ...connectedStore, miotsuPushStatus: null, miotsuPushContextKey: null },
  render: () => <MiotsuIntegrationCard hostTarget={hostTarget} showPushHealth={false} />
})

export const keychainUnavailable = defineFixture({
  width: 760,
  store: {
    ...connectedStore,
    miotsuCredentialProtection: {
      kind: 'unavailable',
      code: 'keychain_unavailable',
      reason: 'the OS keychain is unavailable on this host.'
    }
  },
  render: () => <MiotsuIntegrationCard hostTarget={hostTarget} />
})

export const statusFailed = defineFixture({
  width: 760,
  store: {
    ...connectedStore,
    miotsuConnections: [],
    miotsuStatusError: {
      code: 'transport',
      message: translate(
        'settings.integrations.miotsu.statusTransportError',
        'Kairo could not read Miotsu connections from this runtime.'
      )
    }
  },
  render: () => <MiotsuIntegrationCard hostTarget={hostTarget} />
})
