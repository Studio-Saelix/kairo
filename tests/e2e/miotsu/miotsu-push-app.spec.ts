import http from 'node:http'
import type { Socket } from 'node:net'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect } from '@stablyai/playwright-test'
import type { Locator, Page } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import { waitForSessionReady } from '../desktop/renderer-probes/store'

const TOKEN = 'sct_e2e_synthetic_push_token'
const BASE_PATH = '/api/integrations/saelix-connect/v1'

let server: http.Server
let baseUrl = ''
let deliveryId = 'kairo-e2e-delivery'
const openSockets = new Set<Socket>()

async function startStub(): Promise<void> {
  server = http.createServer((request, response) => {
    void handle(request, response).catch(() => {
      if (!response.headersSent) {
        response.writeHead(500).end()
      }
    })
  })
  server.on('connection', (socket) => {
    openSockets.add(socket)
    socket.on('close', () => openSockets.delete(socket))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') {
    throw new Error('stub has no port')
  }
  baseUrl = `http://127.0.0.1:${address.port}`
}

async function stopStub(): Promise<void> {
  for (const socket of openSockets) {
    socket.destroy()
  }
  await new Promise<void>((resolve) => server.close(() => resolve()))
}

test.use({
  orcaAppExtraEnv: { KAIRO_E2E_MIOTSU_STORE: 'memory' },
  trace: 'off',
  screenshot: 'off',
  video: 'off'
})

test('@headful shows the Miotsu task page and delivery health in a running app', async ({
  orcaPage
}) => {
  await startStub()
  const page = orcaPage
  try {
    await page.setViewportSize({ width: 1400, height: 900 })
    await waitForSessionReady(page)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.addStyleTag({
      content:
        '*, *::before, *::after { animation-duration: 0s !important; animation-delay: 0s !important; transition-duration: 0s !important; transition-delay: 0s !important; }'
    })

    await page.evaluate(() => window.__store!.getState().updateSettings({ machineName: 'Studio' }))
    const connected = await page.evaluate(
      async ({ url, token }) =>
        window.api.miotsu.connect({
          baseUrl: url,
          token,
          account: 'work',
          allowLoopbackHttp: true
        }),
      { url: baseUrl, token: TOKEN }
    )
    expect(connected).toMatchObject({ ok: true })

    await expect
      .poll(async () =>
        page.evaluate(async () => {
          const result = await window.api.miotsu.pushStatus()
          return result.ok ? result.status.state : 'error'
        })
      )
      .toBe('connected')

    await page.evaluate(() => {
      const state = window.__store!.getState()
      state.openSettingsPage()
      state.openSettingsTarget({ pane: 'integrations', repoId: null })
    })
    const card = page.locator('[data-settings-section="integrations-miotsu"]')
    await expect(card).toContainText('Miotsu delivery: connected', { timeout: 30_000 })
    await expect(card).toContainText('This computer is registered as Studio.')
    await shot(
      page,
      card,
      'docs/bug-reproductions/miotsu-push-client/app-integration-card-after.png'
    )

    await page.evaluate(() =>
      window
        .__store!.getState()
        .openTaskPage({ taskSource: 'miotsu' }, { recordTasksInteraction: false })
    )
    await expect(page.locator('[data-miotsu-objectives]')).toContainText(
      'Ship the objective event stream with tested conformance.',
      { timeout: 30_000 }
    )
    await expect(page.locator('[data-miotsu-objectives]')).toContainText('By push')
    await shot(
      page,
      page.locator('[data-task-page]'),
      'docs/bug-reproductions/miotsu-push-client/app-task-page-after.png'
    )
  } finally {
    await stopStub()
  }
})

async function shot(page: Page, locator: Locator, path: string): Promise<void> {
  await locator
    .evaluate((element) => element.scrollIntoView({ block: 'start', inline: 'nearest' }))
    .catch(() => undefined)
  const box = await locator.boundingBox()
  const viewport = page.viewportSize() ?? { width: 1400, height: 900 }
  const cdp = await page.context().newCDPSession(page)
  try {
    await cdp.send('Page.enable')
    const result = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: false,
      ...(box === null
        ? {}
        : {
            clip: {
              x: Math.max(0, box.x),
              y: Math.max(0, box.y),
              width: Math.min(box.width, viewport.width - Math.max(0, box.x)),
              height: Math.min(box.height, viewport.height - Math.max(0, box.y)),
              scale: 1
            }
          })
    })
    writeFileSync(path, Buffer.from(result.data, 'base64'))
  } finally {
    await cdp.detach().catch(() => undefined)
  }
}

async function handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
  const url = new URL(request.url ?? '/', baseUrl)
  if (url.pathname === '/.well-known/saelix-connect') {
    json(response, manifest())
    return
  }
  if (url.pathname === `${BASE_PATH}/tokens/current`) {
    if (request.method === 'DELETE') {
      response.writeHead(204).end()
      return
    }
    json(response, {
      id: 'token-e2e',
      prefix: 'sct_e2e',
      scopes: [
        'project:read',
        'issue:read',
        'comment:read',
        'agent-context:read',
        'objectives:read',
        'objectives:claim',
        'objectives:status',
        'objectives:cancel',
        'evidence:write'
      ],
      projectIds: [],
      createdAt: '2026-12-01T00:00:00.000Z',
      expiresAt: null,
      lastUsedAt: null,
      revokedAt: null
    })
    return
  }
  if (url.pathname === `${BASE_PATH}/objectives/consumers` && request.method === 'POST') {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub sends the registration body it just read.
    const body = JSON.parse(await readBody(request)) as { deliveryId: string; cursor?: string }
    deliveryId = body.deliveryId
    json(response, {
      deliveryId,
      principalId: 'user-e2e',
      displayName: 'Studio',
      bots: [],
      features: ['objectives.push.v1'],
      lastSeenAt: '2026-12-04T09:00:00Z',
      lastCursor: body.cursor ?? 'c-ready',
      registeredAt: '2026-12-04T08:00:00Z'
    })
    return
  }
  if (url.pathname === `${BASE_PATH}/objectives/events`) {
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache'
    })
    response.write(
      sse('c-ready', {
        type: 'ready',
        cursor: 'c-ready',
        deliveryId,
        serverNow: '2026-12-04T09:00:00Z',
        heartbeatMs: 5000,
        retentionSeconds: 604800
      })
    )
    response.write(
      sse('c-objective', {
        type: 'objective',
        cursor: 'c-objective',
        deliveryId,
        objectiveId: 'obj-push-1',
        revision: 1,
        graphVersion: objectiveGraphVersion(),
        status: 'available',
        target: 'worktree',
        repository: 'studio/miotsu',
        baseBranch: 'main',
        issueRefs: [42]
      })
    )
    return
  }
  if (url.pathname === `${BASE_PATH}/objectives`) {
    json(response, { items: [objective()], nextCursor: null })
    return
  }
  if (url.pathname.startsWith(`${BASE_PATH}/objectives/`)) {
    json(response, objective())
    return
  }
  if (url.pathname === `${BASE_PATH}/projects`) {
    json(response, { items: [project()], nextCursor: null })
    return
  }
  if (url.pathname.startsWith(`${BASE_PATH}/projects/`) && url.pathname.includes('/issues')) {
    json(response, { items: [issue()], nextCursor: null })
    return
  }
  if (url.pathname.startsWith(`${BASE_PATH}/projects/`)) {
    json(response, project())
    return
  }
  response.writeHead(404, { 'content-type': 'application/json' })
  response.end(JSON.stringify({ error: { code: 'not_found' } }))
}

function manifest(): Record<string, unknown> {
  const value: Record<string, unknown> = JSON.parse(
    readFileSync(
      join(process.cwd(), 'src/shared/saelix-connect/__fixtures__/valid/discovery-manifest.json'),
      'utf8'
    )
  )
  value.api = {
    baseUrl: `${baseUrl}${BASE_PATH}`,
    contractVersion: '1',
    authentication: [
      { type: 'api-key', header: 'x-api-key', description: 'Synthetic token for E2E.' }
    ]
  }
  value.web = { baseUrl }
  value.profiles = [
    { id: 'planning', version: '1' },
    { id: 'execution', version: '1' }
  ]
  value.capabilities = [
    { name: 'tokens.revoke', version: 1, tier: 'core' },
    { name: 'projects.read', version: 1, tier: 'core' },
    { name: 'issues.read', version: 1, tier: 'core' },
    { name: 'issues.list', version: 1, tier: 'core' },
    { name: 'comments.read', version: 1, tier: 'core' },
    { name: 'agentContext.read', version: 1, tier: 'core' },
    { name: 'attachments.read', version: 1, tier: 'optional' },
    { name: 'objectives.delegate', version: 1, tier: 'core' },
    { name: 'objectives.claim', version: 1, tier: 'core' },
    { name: 'evidence.report', version: 1, tier: 'core' },
    { name: 'objectives.push', version: 1, tier: 'optional' }
  ]
  return value
}

function project(): Record<string, unknown> {
  return {
    project: {
      id: '7',
      key: 'MKT',
      ref: 'acme.MKT',
      name: 'Marketing',
      webUrl: `${baseUrl}/acme/MKT`
    },
    columns: [
      { id: '3', name: 'Todo' },
      { id: '4', name: 'Doing' }
    ],
    labels: [{ id: '5', name: 'contract' }],
    issueTypes: [{ id: '1', name: 'Task' }]
  }
}

function issue(): Record<string, unknown> {
  return {
    id: '42',
    projectId: '7',
    projectRef: 'acme.MKT',
    projectKey: 'MKT',
    identifier: 'MKT-42',
    title: 'Add the objective event stream',
    description: 'Synthetic issue for the push client screenshots.',
    stateId: '3',
    assigneeUserId: null,
    priority: 'high',
    parentId: null,
    labelIds: ['5'],
    links: [],
    pullRequests: [],
    attachments: [],
    webUrl: `${baseUrl}/acme/issue/MKT-42`,
    version: 1,
    archived: false,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-04T09:00:00Z'
  }
}

function objectiveGraphVersion(): string {
  const document = objective().document
  return typeof document === 'object' &&
    document !== null &&
    'graphVersion' in document &&
    typeof document.graphVersion === 'string'
    ? document.graphVersion
    : ''
}

function objective(): Record<string, unknown> {
  const value: Record<string, unknown> = JSON.parse(
    readFileSync(
      join(process.cwd(), 'src/shared/saelix-connect/__fixtures__/valid/objective.json'),
      'utf8'
    )
  )
  value.status = 'available'
  value.target = 'worktree'
  value.deliveryId = deliveryId
  value.desiredOutcome = 'Ship the objective event stream with tested conformance.'
  return value
}

function sse(id: string, payload: Record<string, unknown>): string {
  return `id: ${id}\ndata: ${JSON.stringify(payload)}\n\n`
}

function json(response: http.ServerResponse, body: unknown): void {
  response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(body))
}

async function readBody(request: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks).toString('utf8')
}
