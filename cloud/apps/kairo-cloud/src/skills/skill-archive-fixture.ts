import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'

// Test-only archive builder. It deliberately recomputes every digest itself instead of importing
// the server's validators, so a shared mistake cannot make both sides agree.

const BLOCK = 512

export type FixtureFile = Readonly<{ path: string; bytes: Buffer; executable?: boolean }>

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function describe(file: FixtureFile) {
  const executable = file.executable ?? false
  const exact = sha256(file.bytes)
  let normalized: string | null = null
  if (!file.bytes.includes(0)) {
    try {
      normalized = new TextDecoder('utf-8', { fatal: true })
        .decode(file.bytes)
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
    } catch {
      normalized = null
    }
  }
  const normalizedBytes = normalized === null ? null : Buffer.from(normalized, 'utf8')
  return {
    path: file.path,
    size: file.bytes.length,
    executable,
    classification: (normalized === null ? 'binary' : 'text') as 'text' | 'binary',
    sha256: exact,
    identitySha256:
      normalizedBytes !== null && !executable && !normalizedBytes.equals(file.bytes)
        ? sha256(normalizedBytes)
        : exact
  }
}

function packageDigest(files: ReturnType<typeof describe>[]): string {
  return sha256(
    Buffer.from(
      JSON.stringify(
        files.map((file) => ({
          path: file.path,
          executable: file.executable,
          classification: file.classification,
          identitySha256: file.identitySha256
        }))
      )
    )
  )
}

function octal(value: number, length: number): Buffer {
  const text = value.toString(8).padStart(length - 1, '0')
  return Buffer.from(`${text}\0`, 'latin1')
}

export type RawTarEntry = Readonly<{
  path: string
  bytes?: Buffer
  /** Overrides the size field, for a manifest that lies about its payload. */
  sizeOverride?: number
  /** Raw name-field bytes, for padding and NUL cases the path string cannot express. */
  nameOverride?: Buffer
  /** Raw prefix-field bytes, for padding and NUL cases the path string cannot express. */
  prefixOverride?: Buffer
  type?: string
  mode?: number
}>

function header(entry: RawTarEntry): Buffer {
  const path = Buffer.from(entry.path, 'utf8')
  let name = path
  let prefix = Buffer.alloc(0)
  if (path.length > 100) {
    const slash = path.lastIndexOf(0x2f, 100)
    if (slash <= 0) {
      throw new Error('fixture path does not fit ustar')
    }
    prefix = path.subarray(0, slash)
    name = path.subarray(slash + 1)
  }
  const block = Buffer.alloc(BLOCK)
  ;(entry.nameOverride ?? name).copy(block, 0)
  octal(entry.mode ?? 0o644, 8).copy(block, 100)
  octal(0, 8).copy(block, 108)
  octal(0, 8).copy(block, 116)
  ;(entry.prefixOverride ?? prefix).copy(block, 345)
  octal(entry.sizeOverride ?? entry.bytes?.length ?? 0, 12).copy(block, 124)
  octal(0, 12).copy(block, 136)
  block.fill(0x20, 148, 156)
  Buffer.from(entry.type ?? '0', 'latin1').copy(block, 156)
  Buffer.from('ustar\0', 'latin1').copy(block, 257)
  Buffer.from('00', 'latin1').copy(block, 263)
  Buffer.from('kairo', 'latin1').copy(block, 265)
  Buffer.from('kairo', 'latin1').copy(block, 297)
  let sum = 0
  for (const byte of block) {
    sum += byte
  }
  Buffer.from(`${sum.toString(8).padStart(6, '0')}\0 `, 'latin1').copy(block, 148)
  return block
}

/** A gzipped tar with no end-of-archive marker: callers add whatever ending they want. */
export function rawTar(entries: readonly RawTarEntry[]): Buffer {
  const parts: Buffer[] = []
  for (const entry of entries) {
    parts.push(header(entry))
    const bytes = entry.bytes ?? Buffer.alloc(0)
    if (bytes.length > 0) {
      parts.push(bytes)
    }
    const padding = (BLOCK - (bytes.length % BLOCK)) % BLOCK
    if (padding > 0) {
      parts.push(Buffer.alloc(padding))
    }
  }
  return Buffer.concat(parts)
}

export const TAR_END = Buffer.alloc(BLOCK * 2)

export function gzip(tar: Buffer): Buffer {
  return gzipSync(tar, { level: 9 })
}

const comparePaths = (left: string, right: string): number =>
  left === right ? 0 : left < right ? -1 : 1

const sortedFiles = (files: readonly FixtureFile[]): FixtureFile[] =>
  [...files].sort((left, right) => comparePaths(left.path, right.path))

export function legacyManifest(input: {
  packageId: string
  versionId: string
  name: string
  description?: string
  files: readonly FixtureFile[]
  createdAt?: string
}): Record<string, unknown> {
  const files = sortedFiles(input.files).map(describe)
  return {
    schemaVersion: 1,
    packageId: input.packageId,
    versionId: input.versionId,
    name: input.name,
    description: input.description ?? '',
    createdAt: input.createdAt ?? '2026-01-01T00:00:00.000Z',
    files,
    packageDigest: packageDigest(files)
  }
}

export function bundleManifest(input: {
  packageId: string
  versionId: string
  bundleName: string
  description?: string
  skills: readonly {
    id: string
    name: string
    description?: string
    files: readonly FixtureFile[]
  }[]
  createdAt?: string
}): Record<string, unknown> {
  const skills = [...input.skills]
    .sort((left, right) => comparePaths(left.name, right.name))
    .map((skill) => {
      const files = sortedFiles(skill.files).map(describe)
      return {
        id: skill.id,
        name: skill.name,
        description: skill.description ?? '',
        digest: packageDigest(files),
        files
      }
    })
  return {
    schemaVersion: 1,
    packageId: input.packageId,
    versionId: input.versionId,
    bundleName: input.bundleName,
    description: input.description ?? '',
    createdAt: input.createdAt ?? '2026-01-01T00:00:00.000Z',
    skills,
    bundleDigest: sha256(
      Buffer.from(
        JSON.stringify(
          skills.map((skill) => ({ id: skill.id, name: skill.name, digest: skill.digest }))
        )
      )
    )
  }
}

export function pluginManifest(name: string, version: string): Record<string, unknown> {
  return {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
    name,
    version
  }
}

export function skillArchive(input: {
  packageId: string
  versionId: string
  name: string
  description?: string
  files: readonly FixtureFile[]
  createdAt?: string
  /** Raw override for hostile cases: replaces the finished tar, end marker included. */
  mutate?: (tar: Buffer) => Buffer
}): Buffer {
  const manifest = legacyManifest(input)
  const tar = rawTar([
    { path: 'manifest.json', bytes: Buffer.from(JSON.stringify(manifest), 'utf8') },
    ...sortedFiles(input.files).map((file) => ({
      path: `skill/${file.path}`,
      bytes: file.bytes,
      mode: file.executable === true ? 0o755 : 0o644
    }))
  ])
  const withEnd = Buffer.concat([tar, TAR_END])
  return gzip(input.mutate === undefined ? withEnd : input.mutate(withEnd))
}

export function bundleArchive(input: {
  packageId: string
  versionId: string
  bundleName: string
  description?: string
  skills: readonly {
    id: string
    name: string
    description?: string
    files: readonly FixtureFile[]
  }[]
  createdAt?: string
  pluginVersion?: string
  mutate?: (tar: Buffer) => Buffer
}): Buffer {
  const manifest = bundleManifest(input)
  const plugin = pluginManifest(input.bundleName, input.pluginVersion ?? input.versionId)
  const tar = rawTar([
    { path: 'plugin.json', bytes: Buffer.from(JSON.stringify(plugin), 'utf8') },
    {
      path: 'dev.orca.skill-sharing/manifest.json',
      bytes: Buffer.from(JSON.stringify(manifest), 'utf8')
    },
    ...input.skills
      .slice()
      .sort((left, right) => comparePaths(left.name, right.name))
      .flatMap((skill) =>
        sortedFiles(skill.files).map((file) => ({
          path: `skills/${skill.name}/${file.path}`,
          bytes: file.bytes,
          mode: file.executable === true ? 0o755 : 0o644
        }))
      )
  ])
  const withEnd = Buffer.concat([tar, TAR_END])
  return gzip(input.mutate === undefined ? withEnd : input.mutate(withEnd))
}

export function sha256Hex(bytes: Buffer): string {
  return sha256(bytes)
}

/** The exact multipart body the desktop client sends for a signed policy. */
export function policyMultipart(
  fields: Record<string, string>,
  archive: Buffer
): { body: Buffer; contentType: string } {
  const boundary = 'orca-skill-fixture-boundary'
  const parts: Buffer[] = []
  for (const [name, value] of Object.entries(fields)) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
        'utf8'
      )
    )
  }
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="package.tar.gz"\r\n` +
        `Content-Type: application/vnd.orca.skill+tar+gzip\r\n\r\n`,
      'utf8'
    )
  )
  parts.push(archive)
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'))
  return {
    body: Buffer.concat(parts),
    contentType: `multipart/form-data; boundary=${boundary}`
  }
}

export function skillFiles(name = 'demo', extra: readonly FixtureFile[] = []): FixtureFile[] {
  return [
    {
      path: 'SKILL.md',
      bytes: Buffer.from(
        `---\nname: ${name}\ndescription: ${name} skill\n---\n\n# ${name}\n`,
        'utf8'
      )
    },
    ...extra
  ]
}
