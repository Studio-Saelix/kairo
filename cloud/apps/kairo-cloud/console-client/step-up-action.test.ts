import { describe, expect, it } from 'vitest'
import { submitStepUpAction } from './step-up-action.js'

const options = {
  url: '/admin/api/machines/machine-a/revoke',
  csrfToken: 'csrf-value',
  totp: ' 123456 '
}

function answering(status: number, body: unknown): { calls: RequestInit[]; fetch: typeof fetch } {
  const calls: RequestInit[] = []
  return {
    calls,
    fetch: async (_url, init) => {
      calls.push(init ?? {})
      return new Response(JSON.stringify(body), { status })
    }
  }
}

describe('step-up action', () => {
  it('sends the code with the CSRF header and reports success', async () => {
    const server = answering(200, { revoked: true })
    expect(await submitStepUpAction(options, server.fetch)).toEqual({ ok: true })
    expect(server.calls).toHaveLength(1)
    expect(server.calls[0]?.method).toBe('POST')
    expect((server.calls[0]?.headers as Record<string, string> | undefined)?.['x-kairo-csrf']).toBe(
      'csrf-value'
    )
    expect(JSON.parse(String(server.calls[0]?.body))).toEqual({ totp: '123456' })
  })

  it('sends nothing without an authenticator code', async () => {
    const server = answering(200, {})
    const result = await submitStepUpAction({ ...options, totp: '   ' }, server.fetch)
    expect(result).toMatchObject({ ok: false, code: 'step_up_required' })
    expect(server.calls).toHaveLength(0)
  })

  it('never reports success for a refused, failed or unreadable answer', async () => {
    const rejected = answering(403, { error: 'step_up_invalid' })
    expect(await submitStepUpAction(options, rejected.fetch)).toMatchObject({
      ok: false,
      code: 'step_up_invalid',
      message: expect.stringContaining('was not accepted')
    })
    const broken: typeof fetch = async () => new Response('<html>', { status: 502 })
    expect(await submitStepUpAction(options, broken)).toMatchObject({ ok: false, code: 'internal' })
    const offline: typeof fetch = async () => {
      throw new TypeError('network')
    }
    expect(await submitStepUpAction(options, offline)).toMatchObject({ ok: false, code: 'network' })
  })
})
