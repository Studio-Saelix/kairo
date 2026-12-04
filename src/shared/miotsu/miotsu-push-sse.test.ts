import { describe, expect, it } from 'vitest'
import { MiotsuSseParser, parseMiotsuPushFrame } from './miotsu-push-sse'
import { MIOTSU_PUSH_MAX_FRAME_BYTES } from './miotsu-push-types'

describe('Miotsu SSE parser', () => {
  it('joins data lines and survives chunk boundaries and CRLF', () => {
    const parser = new MiotsuSseParser()
    expect(parser.push('id: c-1\r\ndata: {"type":"obj')).toEqual([])
    expect(parser.push('ective"}\r\n\r\ndata: second\r\n\r\n')).toEqual([
      { id: 'c-1', event: null, data: '{"type":"objective"}' },
      { id: null, event: null, data: 'second' }
    ])
  })

  it('drops the connection when the pending buffer exceeds 64 KiB', () => {
    const parser = new MiotsuSseParser()
    expect(parser.push('x'.repeat(MIOTSU_PUSH_MAX_FRAME_BYTES + 1))).toEqual([])
    expect(parser.overflowed).toBe(true)
    expect(parser.push('\n\n')).toEqual([])
  })

  it('drops the connection when data lines exceed 64 KiB before the blank line', () => {
    const parser = new MiotsuSseParser()
    expect(parser.push(`data: ${'x'.repeat(MIOTSU_PUSH_MAX_FRAME_BYTES + 1)}\n`)).toEqual([])
    expect(parser.overflowed).toBe(true)
    expect(parser.push('\n')).toEqual([])
  })

  it('ignores comments and dispatches a final message without a blank line', () => {
    const parser = new MiotsuSseParser()
    expect(parser.push(': heartbeat\nevent: objective\ndata: {"type":"objective"}')).toEqual([])
    expect(parser.end()).toEqual([{ id: null, event: 'objective', data: '{"type":"objective"}' }])
  })
})

describe('Miotsu push frame parser', () => {
  it('accepts each specified frame and rejects malformed fields', () => {
    expect(
      parseMiotsuPushFrame(
        JSON.stringify({
          type: 'objective',
          cursor: 'c-1',
          deliveryId: 'kairo-studio',
          objectiveId: 'obj-1',
          revision: 1,
          graphVersion: 'g-1',
          status: 'available',
          repository: 'acme/miotsu',
          baseBranch: 'main',
          issueRefs: [42]
        })
      )
    ).toMatchObject({ type: 'objective', status: 'available', issueRefs: [42] })

    expect(
      parseMiotsuPushFrame(
        JSON.stringify({
          type: 'cancel',
          cursor: 'c-2',
          objectiveId: 'obj-1',
          revision: 2,
          cancelledAt: '2026-12-04T09:00:00Z'
        })
      )
    ).toMatchObject({ type: 'cancel', objectiveId: 'obj-1' })

    expect(
      parseMiotsuPushFrame(
        JSON.stringify({
          type: 'reset',
          cursor: 'c-3',
          reason: 'cursor_expired',
          retentionSeconds: 604800
        })
      )
    ).toMatchObject({ type: 'reset', retentionSeconds: 604800 })

    expect(parseMiotsuPushFrame(JSON.stringify({ type: 'unknown', cursor: 'c-4' }))).toBeNull()
    expect(parseMiotsuPushFrame(JSON.stringify({ type: 'cancel', cursor: 4 }))).toBeNull()
    expect(
      parseMiotsuPushFrame(
        JSON.stringify({
          type: 'objective',
          cursor: 'c-5',
          deliveryId: 'kairo-studio',
          objectiveId: 'obj-1',
          revision: 1,
          graphVersion: 'g-1',
          status: 'cancelled',
          repository: 'acme/miotsu',
          baseBranch: 'main',
          issueRefs: [42]
        })
      )
    ).toBeNull()
    expect(parseMiotsuPushFrame('not json')).toBeNull()
  })

  it('requires a server-shaped heartbeat and reset retention', () => {
    expect(
      parseMiotsuPushFrame(
        JSON.stringify({
          type: 'ready',
          cursor: 'c-1',
          deliveryId: 'kairo-studio',
          serverNow: '2026-12-04T09:00:00Z',
          heartbeatMs: 1000,
          retentionSeconds: 604800
        })
      )
    ).toBeNull()
    expect(
      parseMiotsuPushFrame(
        JSON.stringify({
          type: 'reset',
          cursor: 'c-2',
          reason: 'cursor_expired',
          retentionSeconds: 60
        })
      )
    ).toBeNull()
  })
})
