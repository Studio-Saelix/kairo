import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { MIOTSU_READ_RESPONSE_LIMITS, readMiotsuJsonBody } from './miotsu-response-guard'

function json(body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers }
  })
}

describe('Miotsu read response guard', () => {
  it('accepts a normal body inside the caps', async () => {
    const result = await readMiotsuJsonBody(json({ items: [1, 2] }), MIOTSU_READ_RESPONSE_LIMITS)
    expect(result).toEqual({ ok: true, json: { items: [1, 2] } })
  })

  it('rejects a body above the decoded-byte cap', async () => {
    const result = await readMiotsuJsonBody(json({ value: 'x'.repeat(2048) }), {
      ...MIOTSU_READ_RESPONSE_LIMITS,
      maxBytes: 512
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.code).toBe('invalid_response')
      expect(result.error.message).toContain('decoded size cap')
    }
  })

  it('rejects JSON deeper than the depth cap', async () => {
    let value: unknown = 'leaf'
    for (let index = 0; index < 34; index += 1) {
      value = { nested: value }
    }
    const result = await readMiotsuJsonBody(json(value), MIOTSU_READ_RESPONSE_LIMITS)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.message).toContain('deeper than 32 levels')
    }
  })

  it('rejects an array longer than the array cap', async () => {
    const result = await readMiotsuJsonBody(json({ items: Array.from({ length: 10_001 }) }), {
      ...MIOTSU_READ_RESPONSE_LIMITS,
      maxArrayLength: 10_000
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.message).toContain('longer than 10000 elements')
    }
  })

  it('rejects a gzip bomb after decompression', async () => {
    const bomb = gzipSync(Buffer.from(JSON.stringify({ value: 'a'.repeat(4 * 1024 * 1024) })))
    const response = new Response(bomb, {
      headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' }
    })
    const result = await readMiotsuJsonBody(response, {
      ...MIOTSU_READ_RESPONSE_LIMITS,
      maxBytes: 1024 * 1024
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.message).toContain('after decompression')
    }
  })

  it('decompresses a gzip body inside the cap', async () => {
    const body = gzipSync(Buffer.from(JSON.stringify({ id: '42' })))
    const response = new Response(body, {
      headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' }
    })
    const result = await readMiotsuJsonBody(response, MIOTSU_READ_RESPONSE_LIMITS)
    expect(result).toEqual({ ok: true, json: { id: '42' } })
  })

  it('treats a transport-decoded body that still carries content-encoding as decoded', async () => {
    const result = await readMiotsuJsonBody(
      json({ id: '42' }, { 'content-encoding': 'gzip' }),
      MIOTSU_READ_RESPONSE_LIMITS
    )
    expect(result).toEqual({ ok: true, json: { id: '42' } })
  })
})
