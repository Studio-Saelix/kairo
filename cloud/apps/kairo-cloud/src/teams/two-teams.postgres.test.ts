import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { newArtifactSlug } from '../artifacts/artifact-slug.js'
import { ARTIFACTS_ORIGIN, ORIGIN } from './two-teams-config.js'
import {
  bearer,
  newHostKey,
  startTwoTeamsWorld,
  WEBHOOK_SECRET,
  type ConsoleSession,
  type DesktopSession,
  type Person,
  type TwoTeamsWorld
} from './two-teams-fixture.js'

const databaseUrl = process.env.TEST_DATABASE_URL

// In every piece of the first team's data. None of it may show in an answer to the second team.
const MARK = 'ada-private'
const SHARED_MACHINE = 'same-id-in-both-teams'
const INSTALLATION = '40001'

type Member = Readonly<{
  person: Person
  desktop: DesktopSession
  console: ConsoleSession
  host: string
  slug: string
  packageId: string
  versionId: string
  shareId: string
  uploadId: string
  deliveryId: string
  requestId: string
}>

type Case = Readonly<{
  /** What the second team gets when it names something of the first team's. */
  expected: readonly number[]
  send: (world: TwoTeamsWorld, own: Member, other: Member) => Promise<Response>
  /** Works for anyone who has the link, by design (ADR-0013, decision 5). */
  isPublicLink?: true
}>

const hello = (name: string, installation: string): Record<string, unknown> => ({
  v: 1,
  contract: 1,
  hostName: name,
  platform: 'linux',
  runtime: 'serve',
  orcaVersion: '1.0.0',
  promptKinds: [],
  features: ['trigger'],
  sources: ['github'],
  bots: [
    {
      id: 'bot',
      name,
      agent: 'claude',
      members: [],
      paused: false,
      sharedAppWorkspaces: [{ source: 'github', workspaceId: installation, members: [] }]
    }
  ]
})
const workOf = (name: string): Record<string, unknown> => ({
  v: 1,
  epoch: randomUUID(),
  seq: 0,
  leftOut: 0,
  removed: [],
  host: { name, runsWork: true },
  records: [{ kind: 'bot', id: 'bot:1', name, state: 'working', cause: { kind: 'kairo' } }]
})

const asDesktop = (own: Member): Record<string, string> => bearer(own.desktop.accessToken)
const asHost = (own: Member): Record<string, string> => bearer(own.host)
const inConsole = (own: Member): Record<string, string> => ({ cookie: own.console.cookie })
const get =
  (path: (other: Member) => string, headers: (own: Member) => Record<string, string>) =>
  (world: TwoTeamsWorld, own: Member, other: Member): Promise<Response> =>
    world.request(path(other), { headers: headers(own) })
const post =
  (
    path: (other: Member) => string,
    headers: (own: Member) => Record<string, string>,
    body: (other: Member) => unknown = () => ({}),
    method = 'POST'
  ) =>
  (world: TwoTeamsWorld, own: Member, other: Member): Promise<Response> =>
    world.sendJson(path(other), body(other), headers(own), method)
const none = (): Record<string, string> => ({})

const page = (path: string): Case => ({ expected: [200], send: get(() => path, inConsole) })
const refusedConnector = (path: string): Case => ({
  expected: [404],
  send: get(() => path.replace('*', 'state'), asHost)
})

// What runs before a route, and the catch-alls that answer 404 for a path nothing else takes.
const CHECKS_AND_MISSES = [
  'ALL /*',
  'ALL /a/*',
  'ALL /admin',
  'ALL /admin/*',
  'ALL /skills/share/*',
  'ALL /v1/artifacts',
  'ALL /v1/artifacts/*',
  'ALL /v1/connector/*',
  'ALL /v1/skill-grants/*',
  'ALL /v1/skill-packages',
  'ALL /v1/skill-packages/*',
  'ALL /v1/skill-shares',
  'ALL /v1/skill-shares/*',
  'ALL /webhooks/github'
]

// Every route of the service. A new one fails the test below until it is tried here too.
const CASES: Record<string, Case> = {
  'GET /healthz': { expected: [200], send: get(() => '/healthz', none) },
  'GET /readyz': { expected: [200], send: get(() => '/readyz', none) },
  // Answers only on the server itself, never on a public name.
  'GET /status': { expected: [404], send: get(() => '/status', none) },
  'GET /metrics': { expected: [404], send: get(() => '/metrics', none) },

  'GET /v1/desktop/auth/authorize': {
    expected: [400],
    send: get(() => '/v1/desktop/auth/authorize', inConsole)
  },
  'POST /v1/desktop/auth/authorize': {
    expected: [400],
    send: (world) => world.sendForm('/v1/desktop/auth/authorize', {})
  },
  'POST /v1/desktop/auth/session': {
    expected: [400],
    send: post(() => '/v1/desktop/auth/session', none)
  },
  'POST /v1/desktop/auth/refresh': {
    expected: [200],
    // A sign-in of its own, because a refresh replaces the token that the other cases use.
    send: async (world, own) => {
      const { refreshToken } = await world.signInDesktop(own.person)
      return world.sendJson('/v1/desktop/auth/refresh', { refreshToken })
    }
  },
  'POST /v1/desktop/auth/capabilities': {
    expected: [200],
    send: post(() => '/v1/desktop/auth/capabilities', asDesktop)
  },
  'POST /v1/desktop/auth/profile': {
    expected: [404],
    send: (world, own, other) =>
      world.sendJson(
        '/v1/desktop/auth/profile',
        { orgId: other.desktop.cloud.activeOrgId, refreshToken: own.desktop.refreshToken },
        asDesktop(own)
      )
  },
  'POST /v1/desktop/auth/org': {
    expected: [404],
    send: post(
      () => '/v1/desktop/auth/org',
      asDesktop,
      (other) => ({
        orgId: other.desktop.cloud.activeOrgId
      })
    )
  },
  'POST /v1/desktop/auth/logout': {
    expected: [204],
    send: post(
      () => '/v1/desktop/auth/logout',
      none,
      () => ({ refreshToken: 'unknown' })
    )
  },
  // The same machine id as the first team's: it gets a machine of its own.
  'POST /v1/desktop/auth/connector-token': {
    expected: [403],
    send: post(
      () => '/v1/desktop/auth/connector-token',
      asDesktop,
      () => ({
        machineId: 'only-in-the-first-team'
      })
    )
  },
  'GET /v1/desktop/auth/clients/:clientId': {
    expected: [200],
    send: get(() => '/v1/desktop/auth/clients/orca-server', none)
  },
  'GET /.well-known/jwks.json': {
    expected: [200],
    send: get(() => '/.well-known/jwks.json', none)
  },
  'POST /v1/server-sign-in/requests': {
    expected: [400],
    send: post(() => '/v1/server-sign-in/requests', none)
  },
  'POST /v1/server-sign-in/requests/poll': {
    expected: [404],
    send: post(
      () => '/v1/server-sign-in/requests/poll',
      none,
      (other) => ({
        requestId: other.requestId,
        claimToken: 'guessed'
      })
    )
  },
  'POST /v1/server-sign-in/requests/close': {
    expected: [204],
    send: post(
      () => '/v1/server-sign-in/requests/close',
      none,
      (other) => ({
        requestId: other.requestId,
        claimToken: 'guessed'
      })
    )
  },
  'POST /v1/server-sign-in/requests/confirm': {
    expected: [404],
    send: post(
      () => '/v1/server-sign-in/requests/confirm',
      asDesktop,
      (other) => ({
        requestId: other.requestId,
        userCode: 'AAAA-AAAA'
      })
    )
  },
  // Whoever has the link may see what a server calls itself, but not which of your machines asked.
  'GET /connect/:id': {
    expected: [200],
    send: get((other) => `/connect/${other.requestId}`, inConsole)
  },
  'POST /connect/:id': {
    expected: [401],
    send: (world, own, other) =>
      world.sendForm(
        `/connect/${other.requestId}`,
        { action: 'refuse', account: other.person.id },
        inConsole(own)
      )
  },

  'PUT /v1/connector/hello': {
    expected: [200],
    send: post(
      () => '/v1/connector/hello',
      asHost,
      () => hello('ben', INSTALLATION),
      'PUT'
    )
  },
  'POST /v1/connector/poll': {
    expected: [200, 409],
    send: post(
      () => '/v1/connector/poll',
      asHost,
      () => ({ v: 1, helloRev: 1, holdMs: 0 })
    )
  },
  'POST /v1/connector/acks': {
    expected: [204],
    send: async (world, own, other) => {
      const taken = await world.sendJson(
        '/v1/connector/hello',
        hello('ben', INSTALLATION),
        asHost(own),
        'PUT'
      )
      const { helloRev } = (await taken.json()) as { helloRev: number }
      return world.sendJson(
        '/v1/connector/acks',
        {
          v: 1,
          helloRev,
          acks: [{ deliveryId: other.deliveryId, step: 'done', result: { outcome: 'accepted' } }]
        },
        asHost(own)
      )
    }
  },
  'POST /v1/connector/events': {
    expected: [400],
    send: post(() => '/v1/connector/events', asHost)
  },
  'POST /v1/connector/replies': {
    expected: [400],
    send: post(() => '/v1/connector/replies', asHost)
  },
  'GET /v1/connector/work': { expected: [200], send: get(() => '/v1/connector/work', asHost) },
  'PUT /v1/connector/work': {
    expected: [204],
    send: post(
      () => '/v1/connector/work',
      asHost,
      () => workOf('ben'),
      'PUT'
    )
  },
  'POST /v1/connector/actions': {
    expected: [200],
    send: post(() => '/v1/connector/actions', asHost)
  },
  'POST /v1/connector/chat': {
    expected: [200],
    send: post(
      () => '/v1/connector/chat',
      asHost,
      () => ({ v: 1, watchId: randomUUID(), seq: 0, items: [] })
    )
  },
  'POST /v1/connector/github/connect': {
    expected: [200, 400],
    send: post(() => '/v1/connector/github/connect', asHost)
  },
  'POST /v1/connector/github/connect/redeem': {
    expected: [400],
    send: post(() => '/v1/connector/github/connect/redeem', asHost)
  },
  'GET /v1/connector/github/state': {
    expected: [200],
    send: get(() => '/v1/connector/github/state', asHost)
  },
  'DELETE /v1/connector/github/link': {
    expected: [204, 404],
    send: post(
      () => '/v1/connector/github/link',
      asHost,
      () => ({ userId: '1001' }),
      'DELETE'
    )
  },
  'PUT /v1/connector/github/default-bot': {
    expected: [204, 400, 404],
    send: post(
      () => '/v1/connector/github/default-bot',
      asHost,
      () => ({ userId: '1001', botId: 'bot' }),
      'PUT'
    )
  },
  // Only asks GitHub who has a public name; GitHub is out of reach here.
  'GET /v1/connector/github/users': {
    expected: [502],
    send: get(() => '/v1/connector/github/users?q=someone', asHost)
  },
  'GET /oauth/github/start': { expected: [400], send: get(() => '/oauth/github/start', none) },
  'GET /oauth/github/callback': {
    expected: [400],
    send: get(() => '/oauth/github/callback', none)
  },
  'ALL /v1/connector/bot-pages': refusedConnector('/v1/connector/bot-pages'),
  'GET /v1/connector/wake': refusedConnector('/v1/connector/wake'),
  'ALL /v1/shares': refusedConnector('/v1/shares'),
  'ALL /v1/shares/*': refusedConnector('/v1/shares/*'),
  ...Object.fromEntries(
    ['slack', 'linear', 'links', 'access-requests', 'bots'].flatMap((name) => [
      [`ALL /v1/connector/${name}`, refusedConnector(`/v1/connector/${name}`)],
      [`ALL /v1/connector/${name}/*`, refusedConnector(`/v1/connector/${name}/*`)]
    ])
  ),

  'POST /webhooks/github': {
    expected: [401],
    send: post(() => '/webhooks/github', none)
  },

  'GET /v1/artifacts': { expected: [200], send: get(() => '/v1/artifacts', asDesktop) },
  'POST /v1/artifacts': { expected: [400, 415, 422], send: post(() => '/v1/artifacts', asDesktop) },
  'PUT /v1/artifacts/:slug': {
    expected: [400, 403, 404],
    send: post(
      ({ slug }) => `/v1/artifacts/${slug}`,
      asDesktop,
      () => ({}),
      'PUT'
    )
  },
  'DELETE /v1/artifacts/:slug': {
    expected: [404],
    send: (world, own, other) =>
      world.request(`/v1/artifacts/${other.slug}`, { method: 'DELETE', headers: asDesktop(own) })
  },
  'GET /a/:slug': {
    expected: [200, 404],
    isPublicLink: true,
    send: (world, _own, other) => world.request(`/a/${other.slug}`, {}, ARTIFACTS_ORIGIN)
  },

  'POST /v1/skill-packages/uploads': {
    expected: [400],
    send: post(() => '/v1/skill-packages/uploads', asDesktop)
  },
  'POST /v1/skill-packages/uploads/:uploadId/archive': {
    expected: [400, 403, 404, 415],
    send: post(({ uploadId }) => `/v1/skill-packages/uploads/${uploadId}/archive`, asDesktop)
  },
  'POST /v1/skill-packages/uploads/:uploadId/finalize': {
    expected: [404],
    send: (world, own, other) =>
      world.sendJson(
        `/v1/skill-packages/uploads/${other.uploadId}/finalize`,
        { releaseNotes: '' },
        { ...asDesktop(own), 'idempotency-key': randomUUID() }
      )
  },
  'POST /v1/skill-packages/:packageId/shares': {
    expected: [404],
    send: (world, own, other) =>
      world.sendJson(
        `/v1/skill-packages/${other.packageId}/shares`,
        {},
        { ...asDesktop(own), 'idempotency-key': randomUUID() }
      )
  },
  'GET /v1/skill-packages/:packageId': {
    expected: [404],
    send: get(({ packageId }) => `/v1/skill-packages/${packageId}`, asDesktop)
  },
  'GET /v1/skill-packages/by-name/:name': {
    expected: [404],
    send: get(() => `/v1/skill-packages/by-name/${MARK}`, asDesktop)
  },
  'POST /v1/skill-packages/:packageId/versions/:versionId/download-grants': {
    expected: [404],
    send: post(
      ({ packageId, versionId }) =>
        `/v1/skill-packages/${packageId}/versions/${versionId}/download-grants`,
      asDesktop
    )
  },
  'GET /v1/skill-shares': { expected: [200], send: get(() => '/v1/skill-shares', asDesktop) },
  'DELETE /v1/skill-shares/:shareId': {
    expected: [404],
    send: (world, own, other) =>
      world.request(`/v1/skill-shares/${other.shareId}`, {
        method: 'DELETE',
        headers: asDesktop(own)
      })
  },
  'DELETE /v1/skill-packages/:packageId': {
    expected: [404],
    send: (world, own, other) =>
      world.request(`/v1/skill-packages/${other.packageId}`, {
        method: 'DELETE',
        headers: asDesktop(own)
      })
  },
  'GET /v1/skill-shares/:shareId': {
    expected: [200],
    isPublicLink: true,
    send: get(({ shareId }) => `/v1/skill-shares/${shareId}`, none)
  },
  'POST /v1/skill-shares/:shareId/download-grants': {
    expected: [201],
    isPublicLink: true,
    send: post(({ shareId }) => `/v1/skill-shares/${shareId}/download-grants`, none)
  },
  'GET /v1/skill-grants/:token': {
    expected: [403, 404],
    send: get(() => '/v1/skill-grants/guessed', none)
  },
  'GET /skills/share/:shareId': {
    expected: [200],
    isPublicLink: true,
    send: get(({ shareId }) => `/skills/share/${shareId}`, none)
  },

  'GET /admin/login': { expected: [302], send: get(() => '/admin/login', none) },
  'GET /admin/sign-in': { expected: [302], send: get(() => '/admin/sign-in', none) },
  'GET /admin/callback': { expected: [400], send: get(() => '/admin/callback', none) },
  'GET /admin/assets/:name': { expected: [404], send: get(() => '/admin/assets/unknown.js', none) },
  'POST /admin/sign-out': {
    expected: [403],
    send: post(() => '/admin/sign-out', inConsole)
  },
  ...Object.fromEntries(
    [
      '',
      '/next',
      '/status',
      '/inbox',
      '/board',
      '/work',
      '/bots',
      '/bot',
      '/automations',
      '/insights',
      '/usage',
      '/delivery',
      '/limits',
      '/people',
      '/alerts',
      '/page-insight',
      '/hosts',
      '/connectors',
      '/deliveries',
      '/artifacts',
      '/audit',
      '/account',
      '/appearance'
    ].map((name) => [`GET /admin${name}`, page(`/admin${name}`)])
  ),
  ...Object.fromEntries(
    ['hosts', 'bots', 'work', 'actions', 'github', 'deliveries', 'artifacts', 'audit'].map(
      (name) => [`GET /admin/api/${name}`, page(`/admin/api/${name}`)]
    )
  ),
  'GET /admin/api/readiness': {
    expected: [403],
    send: get(() => '/admin/api/readiness', inConsole)
  },
  // Its events have a test of their own below; here it only has to open.
  'GET /admin/api/live': {
    expected: [200],
    send: async (world, own) => {
      const opened = await world.request('/admin/api/live', { headers: inConsole(own) })
      await opened.body?.cancel()
      return new Response(null, { status: opened.status })
    }
  },
  // What goes through it has tests beside it; here the first event is enough.
  'GET /admin/api/chat': {
    expected: [200],
    send: async (world, own) => {
      const opened = await world.request('/admin/api/chat?machine=only-in-the-first-team&bot=bot', {
        headers: inConsole(own)
      })
      const reader = opened.body?.getReader()
      const first = await reader?.read()
      await reader?.cancel()
      return new Response(first?.value, { status: opened.status })
    }
  },
  'POST /admin/api/actions': {
    expected: [404],
    send: (world, own) =>
      world.sendJson(
        '/admin/api/actions',
        {
          machineId: 'only-in-the-first-team',
          requestId: randomUUID(),
          action: { do: 'bot.pause', botId: 'bot', paused: true }
        },
        { ...inConsole(own), 'x-kairo-csrf': own.console.csrf, origin: ORIGIN }
      )
  },
  'POST /admin/api/artifacts/:slug/delete': {
    expected: [404],
    send: (world, own, other) =>
      world.consoleAction(own.person, own.console, `/admin/api/artifacts/${other.slug}/delete`)
  },
  'POST /admin/api/machines/:machineId/revoke': {
    expected: [404],
    send: (world, own) =>
      world.consoleAction(
        own.person,
        own.console,
        '/admin/api/machines/only-in-the-first-team/revoke'
      )
  }
}

describe.skipIf(!databaseUrl)('two teams on one Kairo Cloud', () => {
  let world: TwoTeamsWorld
  let ada: Member
  let ben: Member

  beforeAll(async () => {
    world = await startTwoTeamsWorld(String(databaseUrl))
  }, 60_000)
  afterAll(async () => {
    await world?.stop()
  })

  const seed = async (
    email: string,
    team: string | null,
    mark: string,
    githubUser: number
  ): Promise<Member> => {
    const { db } = world
    const person = await world.addPerson(email, team)
    const desktop = await world.signInDesktop(person)
    const { token } = await world.connect(person, desktop, SHARED_MACHINE)
    const installation = githubUser === 1001 ? INSTALLATION : '40002'
    await world.sendJson('/v1/connector/hello', hello(mark, installation), bearer(token), 'PUT')
    await world.sendJson('/v1/connector/work', workOf(mark), bearer(token), 'PUT')
    await db.query('INSERT INTO machines (account_id, machine_id, name) VALUES ($1, $2, $3)', [
      person.id,
      githubUser === 1001 ? 'only-in-the-first-team' : 'only-in-the-second-team',
      mark
    ])
    const delivery = await db.query(
      `INSERT INTO deliveries
         (account_id, machine_id, conversation_key, seq, kind, dedupe_key, payload, state, expires_at)
       VALUES ($1, $2, $3, 1, $3, $3, $4::jsonb, 'queued', now() + interval '1 hour') RETURNING id`,
      [person.id, SHARED_MACHINE, mark, JSON.stringify({ text: mark })]
    )
    await db.query(
      'INSERT INTO github_links (account_id, github_user_id, login) VALUES ($1, $2, $3)',
      [person.id, githubUser, mark]
    )
    await db.query(
      `INSERT INTO github_installations
         (installation_id, account_id, github_user_id, target_type, target_login, repository_selection)
       VALUES ($1, $2, $3, 'Organization', $4, 'all')`,
      [installation, person.id, githubUser, mark]
    )
    const slug = newArtifactSlug()
    await db.query(
      `INSERT INTO artifacts (account_id, slug, title, original_file_name, source_content_type, byte_size, expires_at)
       VALUES ($1, $2, $3, 'a.html', 'text/html', 10, now() + interval '1 day')`,
      [person.id, slug, mark]
    )
    const [packageId, versionId, shareId] = ['pkg', 'ver', 'share'].map(
      (kind) => `${kind}-${randomBytes(8).toString('hex')}`
    ) as [string, string, string]
    await db.query(
      'INSERT INTO skill_packages (id, account_id, name, description) VALUES ($1, $2, $3, $3)',
      [packageId, person.id, mark]
    )
    await db.query(
      `INSERT INTO skill_package_versions
         (id, package_id, archive_sha256, compressed_bytes, package_digest, manifest, storage_key)
       VALUES ($1, $2, $3, 10, $3, $4::jsonb, $1)`,
      [
        versionId,
        packageId,
        'a'.repeat(64),
        JSON.stringify({ name: mark, description: mark, files: [] })
      ]
    )
    await db.query('INSERT INTO skill_shares (id, package_id, url) VALUES ($1, $2, $3)', [
      shareId,
      packageId,
      `${ORIGIN}/skills/share/${shareId}`
    ])
    const upload = await db.query(
      `INSERT INTO skill_package_uploads
         (account_id, expected_sha256, expected_bytes, quarantine_key, expires_at)
       VALUES ($1, $2, 10, $3, now() + interval '1 hour') RETURNING id`,
      [person.id, 'b'.repeat(64), mark]
    )
    // A server that wants to join this team, started from this person's own desktop.
    const asked = await world.sendJson('/v1/server-sign-in/requests', {
      clientId: 'orca-server',
      codeChallenge: 'A'.repeat(43),
      codeChallengeMethod: 'S256',
      state: 'state',
      nonce: 'nonce',
      scope: 'openid',
      machineLabel: 'new-server',
      machinePlatform: 'linux',
      localProfileId: 'default'
    })
    const { requestId, userCode } = (await asked.json()) as { requestId: string; userCode: string }
    await world.sendJson(
      '/v1/server-sign-in/requests/confirm',
      { requestId, userCode },
      bearer(desktop.accessToken)
    )
    return {
      person,
      desktop,
      host: token,
      slug,
      packageId,
      versionId,
      shareId,
      requestId,
      uploadId: String(upload.rows[0]?.id),
      deliveryId: String(delivery.rows[0]?.id),
      console: await world.signInConsole(person)
    }
  }

  // Every row that names the account, however it is stored.
  const everythingOf = async (person: Person): Promise<Record<string, unknown>> => {
    const tables = await world.db.query(
      `SELECT table_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND column_name = 'account_id' ORDER BY table_name`
    )
    const rows: Record<string, unknown> = {}
    for (const { table_name: table } of tables.rows) {
      const found = await world.db.query(
        `SELECT to_jsonb(t) AS row FROM ${String(table)} t WHERE account_id = $1 ORDER BY to_jsonb(t)::text`,
        [person.id]
      )
      rows[String(table)] = found.rows.map(({ row }) => row)
    }
    const account = await world.db.query(
      'SELECT to_jsonb(a) AS row FROM accounts a WHERE id = $1',
      [person.id]
    )
    return { ...rows, accounts: account.rows }
  }

  beforeEach(async () => {
    await world.reset()
    ada = await seed('ada@example.test', null, MARK, 1001)
    ben = await seed('ben@example.test', 'Ben’s team', 'ben-own', 1002)
  })

  it('tries every route the service has', () => {
    const routes = new Set(world.app().routes.map(({ method, path }) => `${method} ${path}`))
    const untried = [...routes].filter(
      (route) => !(route in CASES) && !CHECKS_AND_MISSES.includes(route)
    )
    expect(untried).toEqual([])
    expect(Object.keys(CASES).filter((route) => !routes.has(route))).toEqual([])
  })

  it('shows and changes nothing of the other team through any of them', async () => {
    const before = await everythingOf(ada.person)
    expect(JSON.stringify(before)).toContain(MARK)
    for (const [route, { expected, send, isPublicLink }] of Object.entries(CASES)) {
      const answer = await send(world, ben, ada)
      const text = await answer.text()
      expect(expected, `${route} answered ${answer.status}: ${text.slice(0, 200)}`).toContain(
        answer.status
      )
      if (!isPublicLink) {
        expect(text, `${route} shows the other team`).not.toContain(MARK)
        expect(text, `${route} names the other account`).not.toContain(ada.person.id)
        expect(text, `${route} names the other person`).not.toContain(ada.person.email)
      }
      expect(await everythingOf(ada.person), `${route} changed the other team`).toEqual(before)
    }
  }, 60_000)

  it('gives each team its own organization, and keeps today’s for the first', () => {
    expect(ada.desktop.cloud).toMatchObject({
      activeOrgId: 'org-configured',
      activeOrgName: 'Configured'
    })
    expect(ben.desktop.cloud).toMatchObject({ activeOrgName: 'Ben’s team' })
    expect(ben.desktop.cloud.activeOrgId).not.toBe('org-configured')
  })

  it('tells only the team whose work changed', async () => {
    const open = async (
      own: Member
    ): Promise<{ seen: () => string; close: () => Promise<void> }> => {
      const stream = await world.request('/admin/api/live', { headers: inConsole(own) })
      const reader = stream.body?.getReader()
      let seen = ''
      void (async () => {
        for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) {
          seen += new TextDecoder().decode(part.value)
        }
      })().catch(() => undefined)
      return { seen: () => seen, close: async () => reader?.cancel() }
    }
    const [adas, bens] = [await open(ada), await open(ben)]
    await expect.poll(() => [adas, bens].map(({ seen }) => seen().length > 0)).toEqual([true, true])
    // Every open page hears once more when the service has only now begun to listen.
    await delay(500)
    const [adasFirst, bensFirst] = [adas.seen(), bens.seen()]
    await world.sendJson('/v1/connector/work', workOf(MARK), asHost(ada), 'PUT')
    await expect
      .poll(() => adas.seen().length, { timeout: 5_000 })
      .toBeGreaterThan(adasFirst.length)
    expect(bens.seen()).toBe(bensFirst)
    await Promise.all([adas.close(), bens.close()])
  })

  it('sends a GitHub event only to the team that can see where it happened', async () => {
    const rule = {
      id: 't',
      automationId: 'a',
      botId: 'bot',
      source: 'github',
      event: 'pr_opened',
      graceMinutes: 5
    }
    for (const { person } of [ada, ben]) {
      await world.db.query(
        `INSERT INTO host_triggers (account_id, machine_id, trigger_id, automation_id, source, event, rule)
         VALUES ($1, $2, 't', 'a', 'github', 'pr_opened', $3::jsonb)`,
        [person.id, SHARED_MACHINE, JSON.stringify(rule)]
      )
    }
    const fixture = readFileSync(
      new URL('../webhooks/__fixtures__/pr-opened-owner.json', import.meta.url),
      'utf8'
    )
    const countOf = async (person: Person): Promise<number> => {
      const found = await world.db.query(
        'SELECT count(*)::int AS count FROM deliveries WHERE account_id = $1',
        [person.id]
      )
      return Number(found.rows[0]?.count)
    }
    const send = async (installation: string, sender: string): Promise<void> => {
      const event = JSON.parse(
        fixture.replaceAll('5001', sender).replaceAll('70001', installation)
      ) as Record<string, unknown>
      const raw = JSON.stringify({ ...event, installation: { id: Number(installation) } })
      const answer = await world.request('/webhooks/github', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-github-event': 'pull_request',
          'x-github-delivery': randomUUID(),
          'x-hub-signature-256': `sha256=${createHmac('sha256', WEBHOOK_SECRET).update(raw).digest('hex')}`
        },
        body: raw
      })
      expect(answer.status).toBe(204)
    }
    await world.db.query(
      'INSERT INTO github_app_settings (singleton, app_bot_user_id) VALUES (true, 50001)'
    )
    const before = [await countOf(ada.person), await countOf(ben.person)]
    await send(INSTALLATION, '1001')
    expect([await countOf(ada.person), await countOf(ben.person)]).toEqual([
      Number(before[0]) + 1,
      before[1]
    ])
    await send('40002', '1002')
    expect([await countOf(ada.person), await countOf(ben.person)]).toEqual([
      Number(before[0]) + 1,
      Number(before[1]) + 1
    ])
  })

  it('revokes a machine in one team and leaves its namesake in the other', async () => {
    const revoked = await world.consoleAction(
      ben.person,
      ben.console,
      `/admin/api/machines/${SHARED_MACHINE}/revoke`
    )
    expect(revoked.status).toBe(200)
    const work = (own: Member): Promise<Response> =>
      world.request('/v1/connector/work', { headers: asHost(own) })
    expect((await work(ben)).status).toBe(403)
    expect((await work(ada)).status).toBe(200)
    expect((await world.request('/v1/artifacts', { headers: asDesktop(ben) })).status).toBe(401)
    expect((await world.request('/v1/artifacts', { headers: asDesktop(ada) })).status).toBe(200)

    const again = await world.signInDesktop(ben.person)
    expect((await world.connect(ben.person, again, SHARED_MACHINE, newHostKey())).status).toBe(200)
    const hosts = await (
      await world.request('/admin/api/hosts', { headers: inConsole(ben) })
    ).text()
    expect(hosts).not.toContain(MARK)
  })
})
