import { createHash, timingSafeEqual } from 'node:crypto'
import type { Context, Hono } from 'hono'
import { z } from 'zod'
import { HourlyRateLimiter } from '../artifacts/artifact-limits.js'
import { CONSOLE_COOKIE, cookieValue } from '../console/console-cookie.js'
import { findConsoleAccount } from '../console/console-store.js'
import type { CredentialRefusal } from './credential-check.js'
import { findAccountById, insertAuditEvent, type AccountRow } from './identity-store.js'
import { createRequestToken, verifyRequestToken } from './request-token.js'
import {
  renderServerApproval,
  renderServerSignInDone,
  renderServerSignInFirst
} from './server-sign-in-page.js'
import type { ServerSignInDeps } from './server-sign-in-service.js'
import {
  answerServerRequest,
  countWrongCode,
  findOpenServerRequest,
  REQUEST_ID,
  type OpenServerRequest
} from './server-sign-in-store.js'

export const SERVER_APPROVAL_PATH = '/connect'
const PAGE_TTL_MS = 10 * 60_000
const PAGE_VIEWS_PER_WINDOW = 60
const LIMIT_WINDOW_MS = 10 * 60_000

const bareCode = (value: string): string => value.toUpperCase().replaceAll(/[\s-]/g, '')

/** The page where a person lets a server join their account, or refuses it (ADR-0013). */
export function mountServerApproval(router: Hono, deps: ServerSignInDeps): void {
  const { db, logger, pageSecret, credentials, html, now } = deps
  const views = new HourlyRateLimiter({ windowMs: LIMIT_WINDOW_MS, now })

  const audit = async (accountId: string, kind: string): Promise<void> => {
    try {
      await insertAuditEvent(db, { accountId, kind })
    } catch (error) {
      logger.warn('audit write failed', {
        kind,
        error: error instanceof Error ? error.name : 'unknown'
      })
    }
  }

  // A page is bound to one request and, once someone is known, to their account.
  const pageFields = (id: string, accountId: string | null): string =>
    `kairo-connect/v1\n${id}\n${accountId ?? ''}`
  // Stands for the authenticator code given a moment ago to sign in on this same page.
  const provenFields = (id: string, accountId: string): string =>
    `kairo-connect-proven/v1\n${id}\n${accountId}`

  const over = (c: Context): Response =>
    html(
      c,
      404,
      renderServerSignInDone(
        'This request is over',
        'It was answered, cancelled, or waited more than 5 minutes. Start again from Kairo.'
      )
    )

  const askToSignIn = (
    c: Context,
    id: string,
    status = 200,
    shown: { email?: string; error?: string; headers?: Record<string, string> } = {}
  ): Response =>
    html(
      c,
      status,
      renderServerSignInFirst({
        path: `${SERVER_APPROVAL_PATH}/${id}`,
        fields: { csrf: createRequestToken(pageSecret, pageFields(id, null), now() + PAGE_TTL_MS) },
        ...(shown.email ? { email: shown.email } : {}),
        ...(shown.error ? { error: shown.error } : {})
      }),
      shown.headers
    )

  const startedFrom = (
    request: OpenServerRequest,
    accountId: string
  ): { machineName: string | null } | null =>
    request.confirmation?.accountId === accountId
      ? { machineName: request.confirmation.machineName }
      : null

  const askToDecide = (
    c: Context,
    request: OpenServerRequest,
    account: AccountRow,
    codeGiven: boolean,
    status = 200,
    shown: { error?: string; headers?: Record<string, string> } = {}
  ): Response =>
    html(
      c,
      status,
      renderServerApproval({
        path: `${SERVER_APPROVAL_PATH}/${request.id}`,
        fields: {
          csrf: createRequestToken(
            pageSecret,
            pageFields(request.id, account.id),
            now() + PAGE_TTL_MS
          ),
          account: account.id,
          ...(codeGiven
            ? {
                proven: createRequestToken(
                  pageSecret,
                  provenFields(request.id, account.id),
                  now() + PAGE_TTL_MS
                )
              }
            : {})
        },
        request,
        account,
        codeGiven,
        startedFrom: startedFrom(request, account.id),
        ...(shown.error ? { error: shown.error } : {})
      }),
      shown.headers
    )

  const consoleAccount = async (c: Context): Promise<AccountRow | null> => {
    const token = cookieValue(c.req.header('cookie'), CONSOLE_COOKIE)
    const accountId = token
      ? await findConsoleAccount(db, createHash('sha256').update(token).digest())
      : null
    const account = accountId ? await findAccountById(db, accountId) : null
    return account && !account.disabledAt ? account : null
  }

  const retryHeaders = (refusal: CredentialRefusal): { headers?: Record<string, string> } =>
    refusal.retryAfterSeconds === undefined
      ? {}
      : { headers: { 'Retry-After': String(refusal.retryAfterSeconds) } }

  const stopped = (c: Context, refusal: CredentialRefusal): Response =>
    html(
      c,
      refusal.status,
      renderServerSignInDone('Sign-in could not continue', refusal.message),
      retryHeaders(refusal).headers
    )

  // True when wrong codes just closed the request.
  const noteWrongCode = async (request: OpenServerRequest, accountId: string): Promise<boolean> => {
    const closed = await countWrongCode(db, request.id)
    if (closed) {
      await audit(accountId, 'host_request_locked')
    }
    return closed
  }

  const locked = (c: Context): Response =>
    html(
      c,
      403,
      renderServerSignInDone(
        'Too many wrong codes',
        'The computer can’t join with this request any more. Start again from Kairo.'
      )
    )

  router.get(`${SERVER_APPROVAL_PATH}/:id`, async (c) => {
    if (!views.take(deps.clientIp(c) ?? 'unknown', PAGE_VIEWS_PER_WINDOW).allowed) {
      return html(
        c,
        429,
        renderServerSignInDone('Too many tries', 'Wait a few minutes, then try again.')
      )
    }
    const id = c.req.param('id').toUpperCase()
    const request = REQUEST_ID.test(id) ? await findOpenServerRequest(db, id) : null
    if (!request) {
      return over(c)
    }
    const account = await consoleAccount(c)
    return account ? askToDecide(c, request, account, false) : askToSignIn(c, id)
  })

  router.post(`${SERVER_APPROVAL_PATH}/:id`, deps.formBody, async (c) => {
    const site = c.req.header('sec-fetch-site')
    if (site !== undefined && site !== 'same-origin') {
      return html(
        c,
        403,
        renderServerSignInDone('This page can’t be used', 'Open the link from Kairo again.')
      )
    }
    const form = z.record(z.string(), z.unknown()).parse(await c.req.parseBody())
    const field = (name: string): string => {
      const value = form[name]
      return typeof value === 'string' ? value : ''
    }
    const id = c.req.param('id').toUpperCase()
    const request = REQUEST_ID.test(id) ? await findOpenServerRequest(db, id) : null
    if (!request) {
      return over(c)
    }
    const ip = deps.clientIp(c)
    const action = field('action')

    if (action === 'sign-in') {
      if (!verifyRequestToken(pageSecret, field('csrf'), pageFields(id, null), now())) {
        return askToSignIn(c, id, 400, { error: 'This page was open too long. Try again.' })
      }
      const email = field('email').trim()
      const result = await credentials.password({
        email,
        password: field('password'),
        totp: field('totp').trim(),
        ip
      })
      if (result.ok) {
        return askToDecide(c, request, result.account, true)
      }
      return result.show === 'stop'
        ? stopped(c, result)
        : askToSignIn(c, id, result.status, {
            email,
            error: result.message,
            ...retryHeaders(result)
          })
    }

    const accountId = field('account')
    const proven = verifyRequestToken(
      pageSecret,
      field('proven'),
      provenFields(id, accountId),
      now()
    )
    const signedIn = await consoleAccount(c)
    const known = proven ? await findAccountById(db, accountId) : signedIn
    if (
      !known ||
      known.disabledAt ||
      known.id !== accountId ||
      !verifyRequestToken(pageSecret, field('csrf'), pageFields(id, accountId), now())
    ) {
      return askToSignIn(c, id, 401, { error: 'Sign in again to answer this.' })
    }
    if (action === 'refuse') {
      if (!(await answerServerRequest(db, { id, accountId, status: 'refused' }))) {
        return over(c)
      }
      await audit(accountId, 'host_request_refused')
      return html(
        c,
        200,
        renderServerSignInDone('Refused', 'The computer didn’t join. You can close this page.')
      )
    }
    if (action !== 'approve') {
      return askToDecide(c, request, known, proven, 400)
    }

    if (
      !startedFrom(request, accountId) &&
      !sameCode(bareCode(field('user_code')), bareCode(request.userCode))
    ) {
      return (await noteWrongCode(request, accountId))
        ? locked(c)
        : askToDecide(c, request, known, proven, 401, {
            error: 'That isn’t the code on the server’s screen.'
          })
    }
    let approved = false
    if (proven) {
      approved = await answerServerRequest(db, { id, accountId, status: 'approved' })
    } else {
      const result = await credentials.code(
        { account: known, totp: field('totp').trim(), ip },
        async (tx) => {
          approved = await answerServerRequest(tx, { id, accountId, status: 'approved' })
        }
      )
      if (!result.ok) {
        if (result.reason === 'wrong_code' && (await noteWrongCode(request, accountId))) {
          return locked(c)
        }
        return result.show === 'stop'
          ? stopped(c, result)
          : askToDecide(c, request, known, false, result.status, {
              error: result.message,
              ...retryHeaders(result)
            })
      }
    }
    if (!approved) {
      return over(c)
    }
    await audit(accountId, 'host_request_approved')
    return html(
      c,
      200,
      renderServerSignInDone(
        'It can join',
        'The computer connects in a few seconds. You can close this page.'
      )
    )
  })
}

function sameCode(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}
