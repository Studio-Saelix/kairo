import type {
  MiotsuPushCancelFrame,
  MiotsuPushFrame,
  MiotsuPushObjectiveFrame,
  MiotsuPushReadyFrame,
  MiotsuPushResetFrame
} from './miotsu-push-types'
import { MIOTSU_PUSH_MAX_FRAME_BYTES } from './miotsu-push-types'

export type MiotsuSseMessage = Readonly<{
  id: string | null
  event: string | null
  data: string
}>

/**
 * Incremental `text/event-stream` parser. It consumes decoded text chunks and emits one message per
 * blank line, joining multi-line `data:` fields. Comments and the retry field are ignored; the
 * reconnect delay is owned by the client. `profiles/execution-v1/03-operations.md` section 14.2.
 */
export class MiotsuSseParser {
  private buffer = ''
  private dataLines: string[] = []
  private id: string | null = null
  private event: string | null = null
  private overflow = false

  constructor(private readonly maxBytes: number = MIOTSU_PUSH_MAX_FRAME_BYTES) {}

  get overflowed(): boolean {
    return this.overflow
  }

  push(chunk: string): MiotsuSseMessage[] {
    if (this.overflow) {
      return []
    }
    this.buffer += chunk
    let trailingCarriageReturn = false
    if (this.buffer.endsWith('\r')) {
      this.buffer = this.buffer.slice(0, -1)
      trailingCarriageReturn = true
    }
    this.buffer = this.buffer.replace(/\r\n/gu, '\n').replace(/\r/gu, '\n')
    if (trailingCarriageReturn) {
      this.buffer += '\r'
    }
    const messages: MiotsuSseMessage[] = []
    for (;;) {
      const newline = this.buffer.indexOf('\n')
      if (newline === -1) {
        break
      }
      const line = this.buffer.slice(0, newline)
      this.buffer = this.buffer.slice(newline + 1)
      const message = this.line(line)
      if (message !== null) {
        messages.push(message)
      }
      if (this.overflow) {
        return []
      }
    }
    this.enforceLimit()
    return this.overflow ? [] : messages
  }

  end(): MiotsuSseMessage[] {
    if (this.overflow) {
      return []
    }
    const messages: MiotsuSseMessage[] = []
    if (this.buffer.length > 0) {
      const message = this.line(this.buffer)
      this.buffer = ''
      if (message !== null) {
        messages.push(message)
      }
    }
    const message = this.dispatch()
    if (message !== null) {
      messages.push(message)
    }
    return messages
  }

  private line(line: string): MiotsuSseMessage | null {
    if (line === '') {
      return this.dispatch()
    }
    if (line.startsWith(':')) {
      return null
    }
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) {
      value = value.slice(1)
    }
    if (field === 'data') {
      this.dataLines.push(value)
    } else if (field === 'event') {
      this.event = value
    } else if (field === 'id' && !value.includes('\u0000')) {
      this.id = value
    }
    this.enforceLimit()
    return null
  }

  private enforceLimit(): void {
    if (this.overflow) {
      return
    }
    const encoder = new TextEncoder()
    const size =
      encoder.encode(this.buffer).length +
      (this.dataLines.length === 0 ? 0 : encoder.encode(this.dataLines.join('\n')).length)
    if (size > this.maxBytes) {
      this.overflow = true
      this.buffer = ''
      this.dataLines = []
      this.id = null
      this.event = null
    }
  }

  private dispatch(): MiotsuSseMessage | null {
    if (this.dataLines.length === 0) {
      this.id = null
      this.event = null
      return null
    }
    const message: MiotsuSseMessage = {
      id: this.id,
      event: this.event,
      data: this.dataLines.join('\n')
    }
    this.dataLines = []
    this.id = null
    this.event = null
    return message
  }
}

function objectiveStatusOf(value: unknown): MiotsuPushObjectiveFrame['status'] | null {
  switch (value) {
    case 'available':
    case 'claimed':
    case 'executing':
    case 'stale':
    case 'failed':
    case 'completed':
      return value
    default:
      return null
  }
}

/** Parses one SSE `data:` payload. An unknown or malformed frame is ignored, never applied. */
export function parseMiotsuPushFrame(data: string): MiotsuPushFrame | null {
  if (new TextEncoder().encode(data).length > MIOTSU_PUSH_MAX_FRAME_BYTES) {
    return null
  }
  let value: unknown
  try {
    value = JSON.parse(data)
  } catch {
    return null
  }
  if (!isRecord(value)) {
    return null
  }
  const cursor = text(value.cursor, 2048)
  if (cursor === null) {
    return null
  }
  switch (value.type) {
    case 'ready': {
      const deliveryId = text(value.deliveryId, 200)
      const serverNow = text(value.serverNow, 64)
      if (
        deliveryId === null ||
        serverNow === null ||
        !isIntegerInRange(value.heartbeatMs, 5_000, 30_000) ||
        !isIntegerInRange(value.retentionSeconds, 86_400, 31_536_000)
      ) {
        return null
      }
      const frame: MiotsuPushReadyFrame = {
        type: 'ready',
        cursor,
        deliveryId,
        serverNow,
        heartbeatMs: value.heartbeatMs,
        retentionSeconds: value.retentionSeconds
      }
      return frame
    }
    case 'objective': {
      const deliveryId = text(value.deliveryId, 200)
      const objectiveId = text(value.objectiveId, 200)
      const graphVersion = text(value.graphVersion, 200)
      const status = objectiveStatusOf(value.status)
      if (
        deliveryId === null ||
        objectiveId === null ||
        graphVersion === null ||
        status === null ||
        !isIntegerInRange(value.revision, 1, Number.MAX_SAFE_INTEGER)
      ) {
        return null
      }
      const target = optionalText(value.target, 200)
      const repository = optionalText(value.repository, 300)
      const baseBranch = optionalText(value.baseBranch, 200)
      const issueRefs = issueRefsOf(value.issueRefs)
      if (target === undefined || repository === undefined || baseBranch === undefined) {
        return null
      }
      if (issueRefs === null) {
        return null
      }
      const frame: MiotsuPushObjectiveFrame = {
        type: 'objective',
        cursor,
        deliveryId,
        objectiveId,
        revision: value.revision,
        graphVersion,
        status,
        ...(target === null ? {} : { target }),
        ...(repository === null ? {} : { repository }),
        ...(baseBranch === null ? {} : { baseBranch }),
        ...(issueRefs === null ? {} : { issueRefs })
      }
      return frame
    }
    case 'cancel': {
      const objectiveId = text(value.objectiveId, 200)
      const cancelledAt = text(value.cancelledAt, 64)
      if (
        objectiveId === null ||
        cancelledAt === null ||
        !isIntegerInRange(value.revision, 1, Number.MAX_SAFE_INTEGER)
      ) {
        return null
      }
      const frame: MiotsuPushCancelFrame = {
        type: 'cancel',
        cursor,
        objectiveId,
        revision: value.revision,
        cancelledAt
      }
      return frame
    }
    case 'reset': {
      if (
        value.reason !== 'cursor_expired' ||
        !isIntegerInRange(value.retentionSeconds, 86_400, 31_536_000)
      ) {
        return null
      }
      const frame: MiotsuPushResetFrame = {
        type: 'reset',
        cursor,
        reason: 'cursor_expired',
        retentionSeconds: value.retentionSeconds
      }
      return frame
    }
    default:
      return null
  }
}

function issueRefsOf(value: unknown): readonly number[] | null {
  if (!Array.isArray(value) || value.length === 0) {
    return null
  }
  const refs: number[] = []
  for (const entry of value) {
    if (!isIntegerInRange(entry, 1, Number.MAX_SAFE_INTEGER)) {
      return null
    }
    refs.push(entry)
  }
  return refs
}

function text(value: unknown, maxLength: number): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength ? value : null
}

function optionalText(value: unknown, maxLength: number): string | null | undefined {
  if (value === undefined) {
    return null
  }
  return text(value, maxLength) ?? undefined
}

function isIntegerInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
