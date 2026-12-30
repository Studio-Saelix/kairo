import { createHash, randomBytes } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ORIGIN } from '../teams/two-teams-config.js'
import {
  bearer,
  hiddenField,
  newHostKey,
  PASSWORD,
  startTwoTeamsWorld,
  type Person,
  type TwoTeamsWorld
} from '../teams/two-teams-fixture.js'

const databaseUrl = process.env.TEST_DATABASE_URL

type Asked = Readonly<{
  requestId: string
  claimToken: string
  userCode: string
  verificationUrl: string
  verifier: string
  state: string
  nonce: string
}>

describe.skipIf(!databaseUrl)('a server that asks to join', () => {
  let world: TwoTeamsWorld
  let ada: Person
  let ben: Person

  beforeAll(async () => {
    world = await startTwoTeamsWorld(String(databaseUrl))
  }, 60_000)
  afterAll(async () => {
    await world?.stop()
  })
  beforeEach(async () => {
    await world.reset()
    ada = await world.addPerson('ada@example.test', null)
    ben = await world.addPerson('ben@example.test', 'Ben’s team')
  })

  const ask = async (extra: Record<string, unknown> = {}): Promise<Asked> => {
    const verifier = randomBytes(32).toString('base64url')
    const state = randomBytes(12).toString('base64url')
    const nonce = randomBytes(12).toString('base64url')
    const answer = await world.sendJson('/v1/server-sign-in/requests', {
      clientId: 'orca-server',
      codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
      codeChallengeMethod: 'S256',
      state,
      nonce,
      scope: 'openid profile email offline_access',
      machineLabel: 'arm-box',
      machinePlatform: 'linux',
      localProfileId: 'default',
      linkedBotNames: ['Bot'],
      ...extra
    })
    expect(answer.status).toBe(201)
    return { ...((await answer.json()) as Asked), verifier, state, nonce }
  }
  const pathOf = (asked: Asked): string => new URL(asked.verificationUrl).pathname
  const poll = async (
    asked: Asked,
    claimToken = asked.claimToken
  ): Promise<Record<string, string>> => {
    await world.db.query('UPDATE server_sign_in_requests SET polled_at = NULL')
    const answer = await world.sendJson('/v1/server-sign-in/requests/poll', {
      requestId: asked.requestId,
      claimToken
    })
    return { http: String(answer.status), ...((await answer.json()) as Record<string, string>) }
  }
  const exchange = (asked: Asked, code: string, verifier = asked.verifier): Promise<Response> =>
    world.sendJson('/v1/desktop/auth/session', {
      code,
      codeVerifier: verifier,
      nonce: asked.nonce,
      redirectUri: `${ORIGIN}/connect`,
      state: asked.state,
      localProfileId: 'default'
    })
  const fieldsOf = (page: string): Record<string, string> => ({
    csrf: hiddenField(page, 'csrf'),
    account: hiddenField(page, 'account'),
    proven: hiddenField(page, 'proven')
  })
  // Opens the page in a browser with no console session and signs in there.
  const openAs = async (person: Person, asked: Asked): Promise<string> => {
    const first = await (await world.request(pathOf(asked))).text()
    expect(first).not.toContain('arm-box')
    expect(first).not.toContain(asked.userCode)
    const answer = await world.sendForm(pathOf(asked), {
      csrf: hiddenField(first, 'csrf'),
      action: 'sign-in',
      email: person.email,
      password: PASSWORD,
      totp: world.freshCode(person)
    })
    expect(answer.status).toBe(200)
    return answer.text()
  }

  it('joins after one approval, connects one machine and shows under its own name', async () => {
    const asked = await ask()
    expect(await poll(asked)).toMatchObject({ status: 'pending' })

    const page = await openAs(ada, asked)
    expect(page).toContain('None of your computers asked for this')
    expect(page).toContain('arm-box')
    // The code is on the server's screen only, or a link alone would be enough to approve.
    expect(page).not.toContain(asked.userCode)
    const approved = await world.sendForm(pathOf(asked), {
      ...fieldsOf(page),
      action: 'approve',
      user_code: asked.userCode.toLowerCase().replace('-', ' ')
    })
    expect(approved.status).toBe(200)

    const answer = await poll(asked)
    expect(answer.status).toBe('approved')
    expect(await poll(asked)).toMatchObject({ status: 'expired' })
    const joined = await exchange(asked, String(answer.code))
    expect(joined.status).toBe(200)
    const session = (await joined.json()) as { accessToken: string; cloud: Record<string, unknown> }
    expect(session.cloud).toMatchObject({
      userId: ada.id,
      activeOrgId: 'org-configured',
      activeOrgName: 'Configured'
    })

    expect((await world.connect(ada, session, 'arm-1')).status).toBe(200)
    const second = await world.connect(ada, session, 'arm-2')
    expect(second).toMatchObject({ status: 403, error: 'machine_mismatch' })
    const console = await world.signInConsole(ada)
    const hosts = await (
      await world.request('/admin/api/hosts', { headers: { cookie: console.cookie } })
    ).json()
    expect((hosts as { hosts: unknown[] }).hosts).toMatchObject([
      { machineId: 'arm-1', name: 'arm-box', platform: 'linux' }
    ])
  })

  it('says which of your machines asked when it was one of them, and only to you', async () => {
    const desktop = await world.signInDesktop(ada)
    const connected = await world.connect(ada, desktop, 'studio-1')
    await world.sendJson(
      '/v1/connector/work',
      {
        v: 1,
        epoch: crypto.randomUUID(),
        seq: 0,
        records: [],
        removed: [],
        leftOut: 0,
        host: { name: 'Studio', runsWork: true }
      },
      bearer(connected.token),
      'PUT'
    )
    const asked = await ask()
    const confirm = (
      body: Record<string, string>,
      token = desktop.accessToken
    ): Promise<Response> =>
      world.sendJson('/v1/server-sign-in/requests/confirm', body, bearer(token))
    expect((await confirm({ requestId: asked.requestId, userCode: 'AAAA-AAAA' })).status).toBe(404)
    expect((await confirm({ requestId: asked.requestId, userCode: asked.userCode })).status).toBe(
      204
    )

    const console = await world.signInConsole(ada)
    const own = await (
      await world.request(pathOf(asked), { headers: { cookie: console.cookie } })
    ).text()
    expect(own).toContain('You started this from Kairo on <strong>Studio</strong>')
    expect(own).toContain(asked.userCode.replace('-', '<i>-</i>'))

    // Someone else's desktop vouches for nothing here.
    const other = await openAs(ben, asked)
    expect(other).toContain('None of your computers asked for this')
    expect(other).not.toContain('Studio')
    const guessed = await world.sendForm(pathOf(asked), { ...fieldsOf(other), action: 'approve' })
    expect(guessed.status).toBe(401)

    const approved = await world.sendForm(
      pathOf(asked),
      { ...fieldsOf(own), action: 'approve', totp: world.freshCode(ada) },
      { cookie: console.cookie }
    )
    expect(approved.status).toBe(200)
    expect(await poll(asked)).toMatchObject({ status: 'approved' })
  })

  it('needs the authenticator code even where the console is open', async () => {
    const asked = await ask()
    const console = await world.signInConsole(ada)
    const headers = { cookie: console.cookie }
    const page = await (await world.request(pathOf(asked), { headers })).text()
    const fields = { ...fieldsOf(page), action: 'approve', user_code: asked.userCode }
    expect((await world.sendForm(pathOf(asked), fields, headers)).status).toBe(400)
    expect(
      (await world.sendForm(pathOf(asked), { ...fields, totp: '000000' }, headers)).status
    ).toBe(401)
    // The page's own fields do nothing without the browser that is signed in.
    expect(
      (await world.sendForm(pathOf(asked), { ...fields, totp: world.freshCode(ada) })).status
    ).toBe(401)
    expect(
      (
        await world.sendForm(
          pathOf(asked),
          { ...fields, totp: world.freshCode(ada) },
          {
            ...headers,
            'sec-fetch-site': 'cross-site'
          }
        )
      ).status
    ).toBe(403)
    expect(await poll(asked)).toMatchObject({ status: 'pending' })
  })

  it('closes after five wrong codes, a refusal, a cancel or five minutes', async () => {
    const guessedAt = await ask()
    const page = await openAs(ada, guessedAt)
    for (const expected of [401, 401, 401, 401, 403]) {
      const guess = await world.sendForm(pathOf(guessedAt), {
        ...fieldsOf(page),
        action: 'approve',
        user_code: 'AAAA-AAAA'
      })
      expect(guess.status).toBe(expected)
    }
    expect(await poll(guessedAt)).toMatchObject({ status: 'denied' })

    const refused = await ask()
    const refusing = await openAs(ada, refused)
    expect(
      (await world.sendForm(pathOf(refused), { ...fieldsOf(refusing), action: 'refuse' })).status
    ).toBe(200)
    expect(await poll(refused)).toMatchObject({ status: 'denied' })

    const cancelled = await ask()
    const waiting = await openAs(ada, cancelled)
    const close = (claimToken: string): Promise<Response> =>
      world.sendJson('/v1/server-sign-in/requests/close', {
        requestId: cancelled.requestId,
        claimToken
      })
    await close('not-the-claim')
    expect(await poll(cancelled)).toMatchObject({ status: 'pending' })
    await close(cancelled.claimToken)
    const late = await world.sendForm(pathOf(cancelled), {
      ...fieldsOf(waiting),
      action: 'approve',
      user_code: cancelled.userCode
    })
    expect(late.status).toBe(404)

    const old = await ask()
    const oldPage = await openAs(ada, old)
    await world.db.query('UPDATE server_sign_in_requests SET expires_at = now() WHERE id = $1', [
      old.requestId
    ])
    expect(
      (
        await world.sendForm(pathOf(old), {
          ...fieldsOf(oldPage),
          action: 'approve',
          user_code: old.userCode
        })
      ).status
    ).toBe(404)
    expect(await poll(old)).toMatchObject({ status: 'expired' })

    const kinds = await world.db.query(
      `SELECT kind FROM audit_events WHERE account_id = $1 AND kind LIKE 'host_request%' ORDER BY id`,
      [ada.id]
    )
    expect(kinds.rows.map((row) => row.kind)).toEqual([
      'host_request_locked',
      'host_request_refused'
    ])
  })

  it('gives the answer only to the server that asked', async () => {
    const asked = await ask()
    const page = await openAs(ada, asked)
    await world.sendForm(pathOf(asked), {
      ...fieldsOf(page),
      action: 'approve',
      user_code: asked.userCode
    })
    expect(await poll(asked, 'someone-elses-claim')).toMatchObject({ http: '404' })
    const { code } = await poll(asked)
    expect(
      (await exchange(asked, String(code), randomBytes(32).toString('base64url'))).status
    ).toBe(400)
  })

  it('cannot vouch for another server, and warns before it leaves an account', async () => {
    const first = await ask()
    const page = await openAs(ada, first)
    await world.sendForm(pathOf(first), {
      ...fieldsOf(page),
      action: 'approve',
      user_code: first.userCode
    })
    const { code } = await poll(first)
    const session = (await (await exchange(first, String(code))).json()) as { accessToken: string }

    const second = await ask({ previousUserId: ben.id })
    const confirmed = await world.sendJson(
      '/v1/server-sign-in/requests/confirm',
      { requestId: second.requestId, userCode: second.userCode },
      bearer(session.accessToken)
    )
    expect(confirmed.status).toBe(404)
    expect(await openAs(ada, second)).toContain('It will leave that one')
    expect(await openAs(ben, second)).not.toContain('It will leave that one')
  })

  it('slows down a server that asks too often, and one address that starts too many', async () => {
    const asked = await ask()
    const body = { requestId: asked.requestId, claimToken: asked.claimToken }
    await world.sendJson('/v1/server-sign-in/requests/poll', body)
    const again = await world.sendJson('/v1/server-sign-in/requests/poll', body)
    expect(await again.json()).toEqual({ status: 'slow_down', intervalSeconds: 10 })
    for (let count = 1; count < 10; count += 1) {
      await ask()
    }
    await expect(ask()).rejects.toThrow()
  })

  it('still refuses the paste-a-code sign-in for servers', async () => {
    const probe = await world.request('/v1/desktop/auth/clients/orca-server')
    expect(probe.status).toBe(200)
    expect((await world.request('/v1/desktop/auth/clients/other')).status).toBe(404)
    const query = new URLSearchParams({
      client_id: 'orca-server',
      response_type: 'code',
      redirect_uri: `${ORIGIN}/v1/desktop/auth/server-sign-in/code`,
      scope: 'openid',
      nonce: 'n',
      state: 's',
      code_challenge: 'A'.repeat(43),
      code_challenge_method: 'S256',
      local_profile_id: 'default'
    })
    expect((await world.request(`/v1/desktop/auth/authorize?${query}`)).status).toBe(400)
  })
})

describe.skipIf(!databaseUrl)('a revoked machine', () => {
  let world: TwoTeamsWorld
  let ada: Person

  beforeAll(async () => {
    world = await startTwoTeamsWorld(String(databaseUrl))
  }, 60_000)
  afterAll(async () => {
    await world?.stop()
  })
  beforeEach(async () => {
    await world.reset()
    ada = await world.addPerson('ada@example.test', null)
  })

  const listArtifacts = (token: string): Promise<Response> =>
    world.request('/v1/artifacts', { headers: bearer(token) })
  const refresh = (refreshToken: string): Promise<Response> =>
    world.sendJson('/v1/desktop/auth/refresh', { refreshToken })
  const revoke = async (machineId: string): Promise<void> => {
    const console = await world.signInConsole(ada)
    const answer = await world.consoleAction(
      ada,
      console,
      `/admin/api/machines/${machineId}/revoke`
    )
    expect(answer.status).toBe(200)
  }

  it('loses its connection, its sign-in and its account at once, and no other machine does', async () => {
    const lost = await world.signInDesktop(ada)
    const kept = await world.signInDesktop(ada)
    const lostToken = (await world.connect(ada, lost, 'lost')).token
    const keptToken = (await world.connect(ada, kept, 'kept')).token
    expect((await listArtifacts(lost.accessToken)).status).toBe(200)

    await revoke('lost')
    expect((await listArtifacts(lost.accessToken)).status).toBe(401)
    expect((await refresh(lost.refreshToken)).status).toBe(401)
    expect((await world.connect(ada, lost, 'another-name')).status).toBe(401)
    expect((await world.request('/v1/connector/work', { headers: bearer(lostToken) })).status).toBe(
      403
    )

    expect((await listArtifacts(kept.accessToken)).status).toBe(200)
    expect((await world.request('/v1/connector/work', { headers: bearer(keptToken) })).status).toBe(
      200
    )
    expect((await refresh(kept.refreshToken)).status).toBe(200)
  })

  it('comes back only with a sign-in from after the revoke', async () => {
    const key = newHostKey()
    const before = await world.signInDesktop(ada)
    const idle = await world.signInDesktop(ada)
    expect((await world.connect(ada, before, 'laptop', key)).status).toBe(200)
    await revoke('laptop')

    // Signed in before the revoke and never connected, so nothing said whose it was until now.
    expect(await world.connect(ada, idle, 'laptop', key)).toMatchObject({
      status: 403,
      error: 'machine_mismatch'
    })
    expect((await listArtifacts(idle.accessToken)).status).toBe(401)

    const after = await world.signInDesktop(ada)
    expect((await world.connect(ada, after, 'laptop', key)).status).toBe(200)
    const kinds = await world.db.query(
      `SELECT kind FROM audit_events WHERE machine_id = 'laptop' AND kind LIKE '%machine%' ORDER BY id`
    )
    expect(kinds.rows.map((row) => row.kind)).toEqual([
      'console_machine_revoked',
      'machine_reinstated'
    ])
  })

  it('takes unnamed sign-ins with it when none is known to be its own', async () => {
    const old = await world.signInDesktop(ada)
    expect((await world.connect(ada, old, 'laptop')).status).toBe(200)
    // As it was before sign-ins were tied to machines.
    await world.db.query('UPDATE session_families SET machine_id = NULL')
    const console = await world.signInConsole(ada)
    await world.consoleAction(ada, console, '/admin/api/machines/laptop/revoke')
    expect((await refresh(old.refreshToken)).status).toBe(401)
    // The browser that did it stays signed in.
    expect(
      (await world.request('/admin/api/hosts', { headers: { cookie: console.cookie } })).status
    ).toBe(200)
  })
})
