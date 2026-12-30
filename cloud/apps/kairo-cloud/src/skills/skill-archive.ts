import { createHash } from 'node:crypto'
import { Transform, type Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import { SKILL_LIMITS } from './skill-limits.js'
import {
  AGENT_PLUGIN_MANIFEST_PATH,
  LEGACY_PACKAGE_MANIFEST_PATH,
  ORCA_SKILL_BUNDLE_MANIFEST_PATH,
  SkillManifestRefusal,
  applyPluginConsistency,
  assertFileMatches,
  describeFile,
  parseBundleManifest,
  parseLegacyManifest,
  parsePluginManifest,
  skillMarkdownName,
  validateSkillPath,
  type BundleManifest,
  type SkillPackageFile
} from './skill-manifest.js'

const BLOCK_BYTES = 512

export class SkillArchiveRefusal extends Error {
  override name = 'SkillArchiveRefusal'
  constructor(readonly reason: string) {
    super(reason)
  }
}

function refuse(reason: string): never {
  throw new SkillArchiveRefusal(reason)
}

const zero = (block: Buffer): boolean => block.every((byte) => byte === 0)

// Reads the decompressed tar and counts every byte against the expanded-stream cap; a bomb stops
// the stream instead of being buffered first.
class ExpandedReader {
  private readonly iterator: AsyncIterator<Buffer | string>
  private chunk: Buffer = Buffer.alloc(0)
  private offset = 0
  private consumed = 0

  constructor(stream: Readable) {
    this.iterator = stream[Symbol.asyncIterator]()
  }

  private async ensure(): Promise<boolean> {
    while (this.offset >= this.chunk.length) {
      const next = await this.iterator.next()
      if (next.done === true) {
        return false
      }
      this.chunk = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value)
      this.offset = 0
    }
    return true
  }

  async readExactOrNull(length: number): Promise<Buffer | null> {
    const result = Buffer.alloc(length)
    let written = 0
    while (written < length) {
      if (!(await this.ensure())) {
        if (written === 0) {
          return null
        }
        refuse('tar_truncated')
      }
      const take = Math.min(length - written, this.chunk.length - this.offset)
      this.chunk.copy(result, written, this.offset, this.offset + take)
      this.offset += take
      written += take
      this.consumed += take
      if (this.consumed > SKILL_LIMITS.maxExpandedBytes) {
        refuse('expanded_size_limit')
      }
    }
    return result
  }

  async readExact(length: number): Promise<Buffer> {
    const result = await this.readExactOrNull(length)
    if (result === null) {
      refuse('tar_truncated')
    }
    return result
  }
}

type TarEntry = Readonly<{ path: string; size: number; executable: boolean }>

// A NUL terminates a name or prefix; anything but zeroes after it is data a strict reader would
// reject, and the installer's own reader would see a different name or prefix.
function readString(header: Buffer, offset: number, length: number): string {
  const limit = offset + length
  const end = header.indexOf(0, offset)
  if (end === -1 || end >= limit) {
    return header.subarray(offset, limit).toString('utf8')
  }
  for (let index = end; index < limit; index += 1) {
    if (header[index] !== 0) {
      refuse('tar_field_padding_invalid')
    }
  }
  return header.subarray(offset, end).toString('utf8')
}

// Numeric fields use the classic `digits NUL space` spelling, so they are read leniently.
function readField(header: Buffer, offset: number, length: number): string {
  const limit = offset + length
  const end = header.indexOf(0, offset)
  return header.subarray(offset, end === -1 || end > limit ? limit : end).toString('utf8')
}

function readOctal(header: Buffer, offset: number, length: number): number {
  const value = readField(header, offset, length).trim()
  if (!/^[0-7]+$/.test(value)) {
    refuse('tar_header_invalid')
  }
  const parsed = Number.parseInt(value, 8)
  if (!Number.isSafeInteger(parsed)) {
    refuse('tar_header_invalid')
  }
  return parsed
}

function validateChecksum(header: Buffer): void {
  const expected = readOctal(header, 148, 8)
  const copy = Buffer.from(header)
  copy.fill(0x20, 148, 156)
  let sum = 0
  for (const byte of copy) {
    sum += byte
  }
  if (sum !== expected) {
    refuse('tar_header_invalid')
  }
}

// Only regular files: no directories, links, devices nor pax/gnu extensions.
function parseHeader(header: Buffer): TarEntry {
  validateChecksum(header)
  if (readString(header, 257, 6) !== 'ustar' || readString(header, 263, 2) !== '00') {
    refuse('tar_format_invalid')
  }
  const type = header[156]
  if (type !== 0 && type !== 0x30) {
    refuse('tar_entry_type_invalid')
  }
  const name = readString(header, 0, 100)
  const prefix = readString(header, 345, 155)
  const path = prefix ? `${prefix}/${name}` : name
  if (path.length === 0) {
    refuse('tar_header_invalid')
  }
  const mode = readOctal(header, 100, 8)
  const size = readOctal(header, 124, 12)
  return { path, size, executable: (mode & 0o111) !== 0 }
}

type Entries = {
  reader: ExpandedReader
  seenPaths: Set<string>
  seenFolded: Set<string>
}

// Validates the path and enforces archive-wide uniqueness before any byte of the entry is read.
async function nextEntry(entries: Entries): Promise<TarEntry> {
  const header = await entries.reader.readExact(BLOCK_BYTES)
  if (zero(header)) {
    refuse('tar_trailing_entry')
  }
  const entry = parseHeader(header)
  validateSkillPath(entry.path)
  const key = entry.path.toLocaleLowerCase('en-US')
  if (entries.seenPaths.has(entry.path) || entries.seenFolded.has(key)) {
    refuse('path_collision')
  }
  entries.seenPaths.add(entry.path)
  entries.seenFolded.add(key)
  return entry
}

async function readPayload(reader: ExpandedReader, entry: TarEntry): Promise<Buffer> {
  if (entry.size > SKILL_LIMITS.maxFileBytes) {
    refuse('file_size_limit')
  }
  const bytes = await reader.readExact(entry.size)
  const padding = (BLOCK_BYTES - (entry.size % BLOCK_BYTES)) % BLOCK_BYTES
  if (padding > 0 && !zero(await reader.readExact(padding))) {
    refuse('tar_padding_invalid')
  }
  return bytes
}

async function readJson(reader: ExpandedReader, entry: TarEntry): Promise<unknown> {
  if (entry.executable) {
    refuse('manifest_invalid')
  }
  if (entry.size === 0 || entry.size > SKILL_LIMITS.maxManifestBytes) {
    refuse('manifest_size_limit')
  }
  const bytes = await readPayload(reader, entry)
  try {
    return JSON.parse(bytes.toString('utf8')) as unknown
  } catch {
    refuse('manifest_invalid')
  }
}

// Two zero blocks end the archive; anything else after them (including non-zero padding) is data a
// real installer would refuse.
async function readArchiveEnd(reader: ExpandedReader): Promise<void> {
  for (let index = 0; index < 2; index += 1) {
    if (!zero(await reader.readExact(BLOCK_BYTES))) {
      refuse('tar_trailing_entry')
    }
  }
  for (;;) {
    const block = await reader.readExactOrNull(BLOCK_BYTES)
    if (block === null) {
      return
    }
    if (!zero(block)) {
      refuse('tar_trailing_data')
    }
  }
}

export type SkillArchiveSummary = Readonly<{
  layout: 'bundle' | 'legacy'
  packageId: string
  versionId: string
  name: string
  description: string
  digest: string
  manifest: unknown
  archiveSha256: string
  compressedBytes: number
}>

type ExpectedFile = Readonly<{ path: string; file: SkillPackageFile; skillName: string }>

function expectedFiles(layout: 'bundle' | 'legacy', manifest: unknown): ExpectedFile[] {
  if (layout === 'legacy') {
    const legacy = manifest as ReturnType<typeof parseLegacyManifest>
    return legacy.files.map((file) => ({
      path: `skill/${file.path}`,
      file,
      skillName: legacy.name
    }))
  }
  const bundle = manifest as BundleManifest
  return bundle.skills.flatMap((skill) =>
    skill.files.map((file) => ({
      path: `skills/${skill.name}/${file.path}`,
      file,
      skillName: skill.name
    }))
  )
}

function summaryOf(
  layout: 'bundle' | 'legacy',
  manifest: BundleManifest | ReturnType<typeof parseLegacyManifest>
): Omit<SkillArchiveSummary, 'archiveSha256' | 'compressedBytes'> {
  if (layout === 'legacy') {
    const legacy = manifest as ReturnType<typeof parseLegacyManifest>
    return {
      layout,
      packageId: legacy.packageId,
      versionId: legacy.versionId,
      name: legacy.name,
      description: legacy.description,
      digest: legacy.packageDigest,
      manifest: legacy
    }
  }
  const bundle = manifest as BundleManifest
  return {
    layout,
    packageId: bundle.packageId,
    versionId: bundle.versionId,
    name: bundle.bundleName,
    description: bundle.description,
    digest: bundle.bundleDigest,
    manifest: bundle
  }
}

function normalize(error: unknown): Error {
  if (error instanceof SkillArchiveRefusal || error instanceof SkillManifestRefusal) {
    return error
  }
  const code = (error as { code?: unknown }).code
  if (typeof code === 'string' && (code.startsWith('Z_') || code.startsWith('ERR_ZLIB_'))) {
    return new SkillArchiveRefusal('gzip_invalid')
  }
  return error instanceof Error ? error : new Error(String(error))
}

/**
 * Streams a quarantined tar.gz, applies every cap to the real bytes and returns what the manifest
 * claims only after recomputing every digest. Nothing is written anywhere: promotion is a rename of
 * the bytes already stored.
 */
export async function inspectSkillArchive(source: Readable): Promise<SkillArchiveSummary> {
  const hash = createHash('sha256')
  let compressedBytes = 0
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      compressedBytes += chunk.length
      if (compressedBytes > SKILL_LIMITS.maxCompressedBytes) {
        callback(new SkillArchiveRefusal('compressed_size_limit'))
        return
      }
      hash.update(chunk)
      callback(null, chunk)
    }
  })
  const gunzip = createGunzip()
  const completion = pipeline(source, meter, gunzip)
  completion.catch(() => undefined)
  const reader = new ExpandedReader(gunzip)
  const entries: Entries = { reader, seenPaths: new Set(), seenFolded: new Set() }

  try {
    const first = await nextEntry(entries)
    let layout: 'bundle' | 'legacy'
    let manifest: BundleManifest | ReturnType<typeof parseLegacyManifest>
    if (first.path === AGENT_PLUGIN_MANIFEST_PATH) {
      layout = 'bundle'
      const plugin = parsePluginManifest(await readJson(reader, first))
      const second = await nextEntry(entries)
      if (second.path !== ORCA_SKILL_BUNDLE_MANIFEST_PATH) {
        refuse('unexpected_entry')
      }
      const bundle = parseBundleManifest(await readJson(reader, second))
      applyPluginConsistency(plugin, bundle)
      manifest = bundle
    } else if (first.path === LEGACY_PACKAGE_MANIFEST_PATH) {
      layout = 'legacy'
      manifest = parseLegacyManifest(await readJson(reader, first))
    } else {
      refuse('unexpected_entry')
    }

    const expected = expectedFiles(layout, manifest)
    let payloadBytes = 0
    for (const item of expected) {
      const entry = await nextEntry(entries)
      if (entry.path !== item.path) {
        refuse('unexpected_entry')
      }
      if (entry.size !== item.file.size) {
        refuse('file_size_mismatch')
      }
      if (entry.executable !== item.file.executable) {
        refuse('file_mode_mismatch')
      }
      const bytes = await readPayload(reader, entry)
      payloadBytes += bytes.length
      if (payloadBytes > SKILL_LIMITS.maxPayloadBytes) {
        refuse('payload_limit')
      }
      assertFileMatches(item.file, describeFile(item.file.path, bytes, entry.executable))
      if (
        item.file.path === 'SKILL.md' &&
        skillMarkdownName(bytes.toString('utf8')) !== item.skillName
      ) {
        refuse('skill_markdown_name_mismatch')
      }
    }
    // Anything after the last manifest file is an extra entry, never silently ignored.
    await readArchiveEnd(reader)

    await completion
    return { ...summaryOf(layout, manifest), archiveSha256: hash.digest('hex'), compressedBytes }
  } catch (error) {
    source.destroy()
    gunzip.destroy()
    await completion.catch(() => undefined)
    throw normalize(error)
  }
}
