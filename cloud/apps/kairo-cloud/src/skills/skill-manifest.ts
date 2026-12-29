import { createHash } from 'node:crypto'
import { z } from 'zod'
import { SKILL_LIMITS } from './skill-limits.js'

export const ORCA_SKILL_BUNDLE_MANIFEST_PATH = 'dev.orca.skill-sharing/manifest.json'
export const AGENT_PLUGIN_MANIFEST_PATH = 'plugin.json'
export const LEGACY_PACKAGE_MANIFEST_PATH = 'manifest.json'
export const AGENT_PLUGIN_SCHEMA_V1 = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json'

export const SKILL_ID = /^[A-Za-z0-9_-]{1,128}$/
export const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/
export const BUNDLE_NAME = /^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/
const SHA256 = /^[a-f0-9]{64}$/
const WINDOWS_RESERVED_SEGMENT = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i
// The installer skips these while observing a package, so a manifest that declares one can never
// round-trip: the extracted tree would be missing a file the manifest lists.
const OS_METADATA_NAMES = new Set(['.ds_store', 'thumbs.db', 'ehthumbs.db', 'desktop.ini'])

function isOsMetadataSegment(segment: string): boolean {
  const folded = segment.toLocaleLowerCase('en-US')
  return OS_METADATA_NAMES.has(folded) || folded.startsWith('._')
}

const FileSchema = z
  .object({
    path: z.string().min(1).max(SKILL_LIMITS.maxPathBytes),
    size: z.number().int().nonnegative().max(SKILL_LIMITS.maxFileBytes),
    executable: z.boolean(),
    classification: z.enum(['text', 'binary']),
    sha256: z.string().regex(SHA256),
    identitySha256: z.string().regex(SHA256)
  })
  .strict()

export type SkillPackageFile = z.infer<typeof FileSchema>

const LegacyManifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    packageId: z.string().regex(SKILL_ID),
    versionId: z.string().regex(SKILL_ID),
    name: z.string().regex(SKILL_NAME),
    description: z.string().max(4096),
    createdAt: z.iso.datetime({ offset: true }),
    files: z.array(FileSchema).min(1).max(SKILL_LIMITS.maxFiles),
    packageDigest: z.string().regex(SHA256)
  })
  .strict()

const BundleSkillSchema = z
  .object({
    id: z.string().regex(SKILL_ID),
    name: z.string().regex(SKILL_NAME),
    description: z.string().max(4096),
    digest: z.string().regex(SHA256),
    files: z.array(FileSchema).min(1).max(SKILL_LIMITS.maxFiles)
  })
  .strict()

const BundleManifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    packageId: z.string().regex(SKILL_ID),
    versionId: z.string().regex(SKILL_ID),
    bundleName: z.string().min(1).max(64).regex(BUNDLE_NAME),
    description: z.string().max(4096),
    createdAt: z.iso.datetime({ offset: true }),
    skills: z.array(BundleSkillSchema).min(1).max(SKILL_LIMITS.maxFiles),
    bundleDigest: z.string().regex(SHA256)
  })
  .strict()

const PluginManifestSchema = z
  .object({
    $schema: z.literal(AGENT_PLUGIN_SCHEMA_V1),
    name: z.string().min(1).max(64).regex(BUNDLE_NAME),
    version: z.string().optional(),
    description: z.string().optional(),
    author: z
      .object({
        name: z.string().optional(),
        email: z.string().optional(),
        url: z.string().optional()
      })
      .strict()
      .optional(),
    homepage: z.string().optional(),
    repository: z.string().optional(),
    license: z.string().optional(),
    keywords: z.array(z.string()).optional(),
    extensions: z.record(z.string(), z.record(z.string(), z.unknown())).optional()
  })
  .strict()

export type LegacyManifest = z.infer<typeof LegacyManifestSchema>
export type BundleManifest = z.infer<typeof BundleManifestSchema>
export type BundleSkill = z.infer<typeof BundleSkillSchema>
export type PluginManifest = z.infer<typeof PluginManifestSchema>
export type SkillManifest = LegacyManifest | BundleManifest

export class SkillManifestRefusal extends Error {
  override name = 'SkillManifestRefusal'
  constructor(readonly reason: string) {
    super(reason)
  }
}

function refuse(reason: string): never {
  throw new SkillManifestRefusal(reason)
}

// The package name is the archive's bundleName, or the legacy manifest's name. It must satisfy the
// same grammar the database and route 6 use, or a legacy name like `legacy-` would pass the archive
// grammar (which allows a trailing hyphen) and fail the insert with a 500.
export function validatePackageName(name: string): void {
  if (!BUNDLE_NAME.test(name) || /[\r\n]/.test(name)) {
    refuse('package_name_invalid')
  }
}

// Mirrors the client's installer rules so anything accepted here also installs on a stock client.
export function validateSkillName(name: string): void {
  if (!SKILL_NAME.test(name) || WINDOWS_RESERVED_SEGMENT.test(name)) {
    refuse('skill_name_invalid')
  }
}

export function validateSkillPath(path: string): void {
  if (
    path !== path.normalize('NFC') ||
    Buffer.byteLength(path, 'utf8') > SKILL_LIMITS.maxPathBytes
  ) {
    refuse('path_invalid')
  }
  if (path.startsWith('/') || path.includes('\\') || path.includes('\0')) {
    refuse('path_invalid')
  }
  const segments = path.split('/')
  if (
    segments.length > SKILL_LIMITS.maxPathDepth ||
    segments.some((segment) => segment === '' || segment === '.' || segment === '..')
  ) {
    refuse('path_invalid')
  }
  for (const segment of segments) {
    if (
      Buffer.byteLength(segment, 'utf8') > SKILL_LIMITS.maxSegmentBytes ||
      // eslint-disable-next-line no-control-regex
      /[\u0000-\u001f]/.test(segment) ||
      ':*?"<>|'.split('').some((character) => segment.includes(character)) ||
      /[ .]$/.test(segment) ||
      WINDOWS_RESERVED_SEGMENT.test(segment) ||
      isOsMetadataSegment(segment)
    ) {
      refuse('path_invalid')
    }
  }
}

const folded = (path: string): string => path.toLocaleLowerCase('en-US')

export function computePackageDigest(files: readonly SkillPackageFile[]): string {
  return createHash('sha256')
    .update(
      JSON.stringify(
        files.map((file) => ({
          path: file.path,
          executable: file.executable,
          classification: file.classification,
          identitySha256: file.identitySha256
        }))
      )
    )
    .digest('hex')
}

export function computeBundleDigest(skills: readonly BundleSkill[]): string {
  return createHash('sha256')
    .update(
      JSON.stringify(
        skills.map((skill) => ({ id: skill.id, name: skill.name, digest: skill.digest }))
      )
    )
    .digest('hex')
}

function validateFileList(
  files: readonly SkillPackageFile[],
  seen: Set<string>
): { bytes: number; count: number } {
  let previous: string | null = null
  let bytes = 0
  for (const file of files) {
    validateSkillPath(file.path)
    if (previous !== null && file.path <= previous) {
      refuse('path_order_invalid')
    }
    previous = file.path
    const key = folded(file.path)
    if (seen.has(key)) {
      refuse('path_collision')
    }
    seen.add(key)
    bytes += file.size
  }
  if (!files.some((file) => file.path === 'SKILL.md')) {
    refuse('skill_markdown_missing')
  }
  return { bytes, count: files.length }
}

export function parseLegacyManifest(value: unknown): LegacyManifest {
  const parsed = LegacyManifestSchema.safeParse(value)
  if (!parsed.success) {
    refuse('manifest_invalid')
  }
  validateSkillName(parsed.data.name)
  validatePackageName(parsed.data.name)
  const seen = new Set<string>()
  const total = validateFileList(parsed.data.files, seen)
  if (total.bytes > SKILL_LIMITS.maxPayloadBytes) {
    refuse('payload_limit')
  }
  if (total.count > SKILL_LIMITS.maxFiles) {
    refuse('file_count_limit')
  }
  if (computePackageDigest(parsed.data.files) !== parsed.data.packageDigest) {
    refuse('digest_mismatch')
  }
  return parsed.data
}

export function parseBundleManifest(value: unknown): BundleManifest {
  const parsed = BundleManifestSchema.safeParse(value)
  if (!parsed.success) {
    refuse('manifest_invalid')
  }
  validatePackageName(parsed.data.bundleName)
  const names = new Set<string>()
  const ids = new Set<string>()
  let previousName: string | null = null
  let totalBytes = 0
  let totalFiles = 0
  for (const skill of parsed.data.skills) {
    if (previousName !== null && skill.name <= previousName) {
      refuse('skill_order_invalid')
    }
    previousName = skill.name
    validateSkillName(skill.name)
    const key = folded(skill.name)
    if (names.has(key) || ids.has(skill.id)) {
      refuse('skill_collision')
    }
    names.add(key)
    ids.add(skill.id)
    // Uniqueness and ordering are per skill: two skills may both contain SKILL.md.
    const totals = validateFileList(skill.files, new Set<string>())
    totalBytes += totals.bytes
    totalFiles += totals.count
    if (computePackageDigest(skill.files) !== skill.digest) {
      refuse('skill_digest_mismatch')
    }
    if (totalBytes > SKILL_LIMITS.maxPayloadBytes) {
      refuse('payload_limit')
    }
    if (totalFiles > SKILL_LIMITS.maxFiles) {
      refuse('file_count_limit')
    }
  }
  if (totalBytes > SKILL_LIMITS.maxPayloadBytes) {
    refuse('payload_limit')
  }
  if (totalFiles > SKILL_LIMITS.maxFiles) {
    refuse('file_count_limit')
  }
  if (computeBundleDigest(parsed.data.skills) !== parsed.data.bundleDigest) {
    refuse('digest_mismatch')
  }
  return parsed.data
}

export function parsePluginManifest(value: unknown): PluginManifest {
  const parsed = PluginManifestSchema.safeParse(value)
  if (!parsed.success) {
    refuse('plugin_manifest_invalid')
  }
  return parsed.data
}

export function applyPluginConsistency(plugin: PluginManifest, manifest: BundleManifest): void {
  if (plugin.name !== manifest.bundleName) {
    refuse('plugin_manifest_inconsistent')
  }
  if (plugin.version !== manifest.versionId) {
    refuse('plugin_manifest_inconsistent')
  }
}

export type ObservedFile = Readonly<{
  path: string
  size: number
  executable: boolean
  classification: 'text' | 'binary'
  sha256: string
  identitySha256: string
}>

const utf8 = new TextDecoder('utf-8', { fatal: true })

// Text identity normalizes line endings for a non-executable file, exactly like the client.
export function describeFile(path: string, bytes: Buffer, executable: boolean): ObservedFile {
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  let normalized: string | null = null
  if (!bytes.includes(0)) {
    try {
      normalized = utf8.decode(bytes).replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    } catch {
      normalized = null
    }
  }
  const normalizedBytes = normalized === null ? null : Buffer.from(normalized, 'utf8')
  const classification = normalized === null ? 'binary' : 'text'
  const identitySha256 =
    normalizedBytes !== null && !executable && !normalizedBytes.equals(bytes)
      ? createHash('sha256').update(normalizedBytes).digest('hex')
      : sha256
  return { path, size: bytes.length, executable, classification, sha256, identitySha256 }
}

export function assertFileMatches(expected: SkillPackageFile, observed: ObservedFile): void {
  if (
    observed.path !== expected.path ||
    observed.size !== expected.size ||
    observed.executable !== expected.executable ||
    observed.classification !== expected.classification ||
    observed.sha256 !== expected.sha256 ||
    observed.identitySha256 !== expected.identitySha256
  ) {
    refuse('file_identity_mismatch')
  }
}

function stripQuotePair(value: string): string {
  const trimmed = value.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

// The installer's discovery normalises a `name:` frontmatter value (plain, quoted or block scalar)
// and falls back to the first level-one heading when it is empty. Duplicate `name:` keys are
// ambiguous — the installer's map would silently keep the last — so they are refused outright.
export function skillMarkdownName(markdown: string): string | null {
  const normalized = markdown
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r$/, '')
  const frontmatter = /^---\s*\n([\s\S]*?)\n---\s*(?:\n|$)/.exec(normalized)
  let declared: string | null = null
  if (frontmatter !== null) {
    const lines = (frontmatter[1] ?? '').split('\n')
    let seen = 0
    for (let index = 0; index < lines.length; index += 1) {
      const match = /^name:\s*(.*)$/.exec(lines[index] ?? '')
      if (match === null) {
        continue
      }
      seen += 1
      if (seen > 1) {
        refuse('skill_markdown_name_duplicate')
      }
      const value = (match[1] ?? '').trim()
      if (value === '|' || value === '|-' || value === '>' || value === '>-') {
        const block: string[] = []
        for (index += 1; index < lines.length; index += 1) {
          const line = lines[index] ?? ''
          if (!/^(?:\s{2,}|\s*$)/.test(line)) {
            break
          }
          block.push(line.replace(/^\s{2}/, ''))
        }
        const joined = block
          .join(value.startsWith('>') ? ' ' : '\n')
          .replace(/\s+/g, ' ')
          .trim()
        declared = joined.length > 0 ? joined : null
        continue
      }
      // Quoted values are unquoted first and trimmed again: `name: "  x  "` is `x`, as discovery
      // resolves it.
      const name = stripQuotePair(value).trim()
      declared = name.length > 0 ? name : null
    }
  }
  if (declared !== null) {
    return declared
  }
  const body = frontmatter === null ? normalized : normalized.slice(frontmatter[0].length)
  const heading = /^#\s+(.+)$/m.exec(body)
  const name = heading?.[1]?.trim() ?? ''
  return name.length > 0 ? name : null
}
