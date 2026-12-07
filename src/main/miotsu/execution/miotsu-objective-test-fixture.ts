import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseDiscoveryManifestJson } from '../../../shared/saelix-connect/discovery-manifest'
import {
  memorySecretStore,
  temporaryCredentialStore
} from '../credentials/miotsu-credential-test-fixture'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { MiotsuObjectiveService } from './miotsu-objective-service'
import type { MiotsuObjectiveRuntime } from './miotsu-objective-service-context'
import { FakeObjectiveServer } from './miotsu-objective-test-server'
import type { MiotsuObjectiveExecutionPorts } from './miotsu-objective-execution-ports'
import type { MiotsuObjectiveRecord } from '../../../shared/miotsu/miotsu-objective-types'

export { FakeObjectiveServer } from './miotsu-objective-test-server'
export { objectiveFixture } from './miotsu-objective-test-data'

const INSTALLATION = '3f2504e0-4f89-41d3-9a0c-0305e82c3301'
const API_ORIGIN = 'https://miotsu.example.test'

export async function createObjectiveTestContext(
  options: {
    objective?: MiotsuObjectiveRecord
    capabilities?: readonly string[]
    profiles?: readonly { id: string; version: string }[]
    scopes?: readonly string[]
    token?: string
    server?: FakeObjectiveServer
    dbDirectory?: string
    executionRef?: string
    executionRefFactory?: () => string
    execution?: MiotsuObjectiveExecutionPorts
    ownerId?: string
    transitionIssue?: MiotsuObjectiveRuntime['transitionIssue']
  } = {}
): Promise<{
  service: MiotsuObjectiveService
  db: OrchestrationDb
  server: FakeObjectiveServer
  store: Awaited<ReturnType<typeof temporaryCredentialStore>>['store']
  directory: string
  cleanup: () => Promise<void>
}> {
  const directory =
    options.dbDirectory ?? (await mkdtemp(join(tmpdir(), 'kairo-miotsu-objective-service-')))
  const { store } = await temporaryCredentialStore(memorySecretStore())
  const server = options.server ?? new FakeObjectiveServer(options.objective)
  const manifest = manifestWith(options)
  await store.saveToken(
    { installationId: INSTALLATION, apiOrigin: API_ORIGIN, account: 'work' },
    options.token ?? 'sct_test_token_value_for_execution_profile'
  )
  await store.saveConnection({
    version: 1,
    installationId: INSTALLATION,
    apiOrigin: API_ORIGIN,
    account: 'work',
    apiBaseUrl: manifest.api.baseUrl,
    manifestOrigin: API_ORIGIN,
    webOrigin: API_ORIGIN,
    loopbackHttp: false,
    confirmedApiOrigin: false,
    authentication: { type: 'api-key', header: 'x-api-key' },
    pinnedAddresses: { 'miotsu.example.test': ['93.184.216.34'] },
    level: 4,
    scopes: [
      ...(options.scopes ?? [
        'objectives:read',
        'objectives:claim',
        'objectives:status',
        'objectives:cancel',
        'evidence:write',
        'issue:transition'
      ])
    ],
    projectIds: [],
    tokenPrefix: 'sct_test…',
    expiresAt: null,
    connectedAt: '2026-12-02T00:00:00Z',
    lastVerifiedAt: '2026-12-02T00:00:00Z',
    manifest
  })
  const db = new OrchestrationDb(join(directory, 'orchestration.db'))
  const service = new MiotsuObjectiveService({
    store,
    db,
    apiTransport: server.transport,
    ...(options.execution === undefined ? {} : { execution: options.execution }),
    ...(options.ownerId === undefined ? {} : { ownerId: options.ownerId }),
    transitionIssue:
      options.transitionIssue ??
      (async ({ issueId }) => ({
        ok: true as const,
        transition: {
          issueId,
          toStateId: 'done',
          stateId: 'done',
          stateName: 'Done',
          transitionedAt: new Date().toISOString()
        }
      })),
    createExecutionRef:
      options.executionRefFactory ?? (() => options.executionRef ?? 'kairo-execution-ref-1'),
    createKey: (() => {
      let count = 0
      return () => `kairo-test-key-${++count}`
    })()
  })
  return {
    service,
    db,
    server,
    store,
    directory,
    cleanup: async () => {
      try {
        db.close()
      } catch {}
      await rm(directory, { recursive: true, force: true })
    }
  }
}

function manifestWith(options: {
  capabilities?: readonly string[]
  profiles?: readonly { id: string; version: string }[]
}) {
  const source: Record<string, unknown> = JSON.parse(
    readFileSync(
      join(
        import.meta.dirname,
        '..',
        '..',
        '..',
        'shared',
        'saelix-connect',
        '__fixtures__',
        'valid',
        'discovery-manifest.json'
      ),
      'utf8'
    )
  )
  source.profiles = options.profiles ?? [
    { id: 'planning', version: '1' },
    { id: 'execution', version: '1' }
  ]
  const names = options.capabilities ?? [
    'tokens.revoke',
    'projects.read',
    'issues.read',
    'issues.list',
    'comments.read',
    'agentContext.read',
    'issues.create',
    'issues.transition',
    'comments.create',
    'pullRequests.link',
    'objectives.delegate',
    'objectives.claim',
    'evidence.report'
  ]
  source.capabilities = names.map((name) => ({
    name,
    version: 1,
    tier: name.startsWith('objectives.') || name === 'evidence.report' ? 'core' : 'core'
  }))
  const parsed = parseDiscoveryManifestJson(JSON.stringify(source), {
    manifestOrigin: API_ORIGIN
  })
  if (!parsed.ok) {
    throw new Error(`invalid test manifest: ${JSON.stringify(parsed.failures)}`)
  }
  return parsed.manifest
}
