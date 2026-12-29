import type { Readable } from 'node:stream'

const HEADER_LIMIT = 8 * 1024
const FIELD_LIMIT = 8 * 1024
const MAX_FIELDS = 16
const FILENAME = 'package.tar.gz'
const CONTENT_TYPE = 'application/vnd.orca.skill+tar+gzip'

export class UploadBodyRefusal extends Error {
  override name = 'UploadBodyRefusal'
  constructor(readonly reason: string) {
    super(reason)
  }
}

function refuse(reason: string): never {
  throw new UploadBodyRefusal(reason)
}

export function multipartBoundary(contentType: string | undefined): string | null {
  if (!contentType) {
    return null
  }
  const match = /^multipart\/form-data\s*;(.*)$/i.exec(contentType.trim())
  if (!match) {
    return null
  }
  const boundary = /(?:^|;)\s*boundary=(?:"([^"]{1,70})"|([^;\s]{1,70}))(?:\s*;|\s*$)/i.exec(
    match[1] ?? ''
  )
  return boundary?.[1] ?? boundary?.[2] ?? null
}

class ChunkReader {
  private readonly iterator: AsyncIterator<Buffer | string>
  private buffer: Buffer = Buffer.alloc(0)
  private total = 0

  constructor(
    stream: Readable,
    private readonly maxBytes: number
  ) {
    this.iterator = stream[Symbol.asyncIterator]()
  }

  private async fill(): Promise<boolean> {
    const next = await this.iterator.next()
    if (next.done === true) {
      return false
    }
    const chunk = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value)
    this.total += chunk.length
    if (this.total > this.maxBytes) {
      refuse('body_too_large')
    }
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk])
    return true
  }

  async readExact(length: number): Promise<Buffer> {
    while (this.buffer.length < length) {
      if (!(await this.fill())) {
        refuse('body_truncated')
      }
    }
    const value = this.buffer.subarray(0, length)
    this.buffer = this.buffer.subarray(length)
    return value
  }

  /** Bytes before `delimiter`, consuming it; null when the body ends first. */
  async readUntil(delimiter: Buffer, limit: number): Promise<Buffer | null> {
    for (;;) {
      const index = this.buffer.indexOf(delimiter)
      if (index !== -1) {
        const value = this.buffer.subarray(0, index)
        this.buffer = this.buffer.subarray(index + delimiter.length)
        return value
      }
      if (this.buffer.length > limit) {
        refuse('part_too_large')
      }
      if (!(await this.fill())) {
        return null
      }
    }
  }

  /** Streams bytes before `delimiter` without ever holding the whole part. */
  async streamUntil(
    delimiter: Buffer,
    limit: number,
    write: (chunk: Buffer) => Promise<void>
  ): Promise<{ bytes: number; matched: boolean }> {
    let written = 0
    for (;;) {
      const index = this.buffer.indexOf(delimiter)
      if (index !== -1) {
        const value = this.buffer.subarray(0, index)
        written += value.length
        if (written > limit) {
          refuse('file_too_large')
        }
        if (value.length > 0) {
          await write(value)
        }
        this.buffer = this.buffer.subarray(index + delimiter.length)
        return { bytes: written, matched: true }
      }
      // Keep the longest suffix that could still be the start of the delimiter.
      const safe = this.buffer.length - delimiter.length + 1
      if (safe > 0) {
        const value = this.buffer.subarray(0, safe)
        written += value.length
        if (written > limit) {
          refuse('file_too_large')
        }
        await write(value)
        this.buffer = this.buffer.subarray(safe)
      }
      if (!(await this.fill())) {
        return { bytes: written, matched: false }
      }
    }
  }

  async drain(): Promise<void> {
    for (;;) {
      if (this.buffer.length > 0) {
        if (this.buffer.some((byte) => byte !== 0x0d && byte !== 0x0a)) {
          refuse('body_trailing_data')
        }
        this.buffer = Buffer.alloc(0)
      }
      if (!(await this.fill())) {
        return
      }
    }
  }
}

type Part = Readonly<{ name: string; filename: string | null; contentType: string }>

function parsePartHeaders(block: Buffer): Part {
  const text = block.toString('utf8')
  let disposition: string | null = null
  let contentType = ''
  for (const line of text.split('\r\n')) {
    const separator = line.indexOf(':')
    if (separator <= 0) {
      continue
    }
    const name = line.slice(0, separator).trim().toLowerCase()
    const value = line.slice(separator + 1).trim()
    if (name === 'content-disposition') {
      disposition = value
    }
    if (name === 'content-type') {
      contentType = value
    }
  }
  if (disposition === null) {
    refuse('part_headers_invalid')
  }
  const match = /^form-data\s*;(.*)$/i.exec(disposition)
  if (match === null) {
    refuse('part_headers_invalid')
  }
  const parameters = match[1] ?? ''
  const field = /(?:^|;)\s*name="([^"]{1,128})"/.exec(parameters)
  const file = /(?:^|;)\s*filename="([^"]{1,255})"/.exec(parameters)
  if (field === null || field[1] === undefined) {
    refuse('part_headers_invalid')
  }
  return { name: field[1], filename: file?.[1] ?? null, contentType }
}

export type UploadBodyResult = Readonly<{
  fields: Record<string, string>
  bytes: number
}>

/**
 * Reads the signed-policy multipart post: small fields first, then the archive as the last part.
 * The file is streamed into `write`, never buffered; every part and the whole body are capped.
 */
export async function readUploadMultipart(input: {
  body: Readable
  contentType: string | undefined
  /** Whole request cap, including the envelope. */
  maxBytes: number
  /** The archive cap the policy declares. */
  maxFileBytes: number
  write: (chunk: Buffer) => Promise<void>
}): Promise<UploadBodyResult> {
  const boundary = multipartBoundary(input.contentType)
  if (boundary === null) {
    refuse('content_type_invalid')
  }
  const reader = new ChunkReader(input.body, input.maxBytes)
  const delimiter = Buffer.from(`\r\n--${boundary}`, 'latin1')
  const leading = Buffer.from(`--${boundary}`, 'latin1')

  const open = await reader.readUntil(Buffer.from('\r\n'), 256)
  if (open === null || !open.equals(leading)) {
    refuse('multipart_invalid')
  }

  const fields: Record<string, string> = {}
  let file: { bytes: number } | null = null

  for (;;) {
    // The file must be the last part; a field or a second file after it is not the client's shape.
    if (file !== null) {
      refuse('multipart_order_invalid')
    }
    const headerBlock = await reader.readUntil(Buffer.from('\r\n\r\n'), HEADER_LIMIT)
    if (headerBlock === null) {
      refuse('body_truncated')
    }
    const part = parsePartHeaders(headerBlock)

    if (part.name === 'file') {
      if (part.filename !== FILENAME || part.contentType.toLowerCase() !== CONTENT_TYPE) {
        refuse('file_part_invalid')
      }
      const streamed = await reader.streamUntil(delimiter, input.maxFileBytes, input.write)
      if (!streamed.matched) {
        refuse('body_truncated')
      }
      file = { bytes: streamed.bytes }
    } else {
      if (Object.keys(fields).length >= MAX_FIELDS || fields[part.name] !== undefined) {
        refuse('field_invalid')
      }
      const value = await reader.readUntil(delimiter, FIELD_LIMIT)
      if (value === null) {
        refuse('body_truncated')
      }
      fields[part.name] = value.toString('utf8')
    }

    const next = await reader.readExact(2)
    if (next.equals(Buffer.from('--'))) {
      await reader.drain()
      break
    }
    if (!next.equals(Buffer.from('\r\n'))) {
      refuse('multipart_invalid')
    }
  }

  if (file === null) {
    refuse('file_part_missing')
  }
  return { fields, bytes: file.bytes }
}
