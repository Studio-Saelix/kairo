import { Readable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { inspectSkillArchive } from './skill-archive.js'
import {
  TAR_END,
  bundleArchive,
  gzip,
  legacyManifest,
  rawTar,
  skillArchive,
  skillFiles,
  sha256Hex,
  type RawTarEntry
} from './skill-archive-fixture.js'
import { SkillManifestRefusal, validateSkillPath } from './skill-manifest.js'

const inspect = (bytes: Buffer) => inspectSkillArchive(Readable.from(bytes))

async function refusal(bytes: Buffer): Promise<string> {
  try {
    await inspect(bytes)
  } catch (error) {
    const reason = (error as { reason?: unknown }).reason
    return typeof reason === 'string' ? reason : 'no_reason'
  }
  throw new Error('expected the archive to be refused')
}

const files = skillFiles([{ path: 'README.md', bytes: Buffer.from('# readme\n', 'utf8') }])
const LEGACY = {
  packageId: 'pkg-legacy-1',
  versionId: 'ver-legacy-1',
  name: 'demo',
  description: 'A demo skill',
  files
}
const BUNDLE = {
  packageId: 'pkg-bundle-1',
  versionId: 'ver-bundle-1',
  bundleName: 'demo-bundle',
  description: 'Two demos',
  skills: [
    { id: 'skill-a', name: 'alpha', description: 'alpha', files },
    {
      id: 'skill-b',
      name: 'beta',
      description: 'beta',
      files: skillFiles([{ path: 'scripts/run.sh', bytes: Buffer.from('#!/bin/sh\necho hi\n'), executable: true }])
    }
  ]
}

const ONE_FILE = { path: 'SKILL.md', bytes: Buffer.from('# demo\n') }

// A legacy envelope whose declared file list is fixed, so an entry's path, type, size or mode can
// be tampered with independently of the manifest.
function rawLegacy(entries: readonly RawTarEntry[]): Buffer {
  const manifest = legacyManifest({ ...LEGACY, files: [ONE_FILE] })
  return gzip(
    Buffer.concat([
      rawTar([
        { path: 'manifest.json', bytes: Buffer.from(JSON.stringify(manifest), 'utf8') },
        ...entries
      ]),
      TAR_END
    ])
  )
}

describe('inspectSkillArchive', () => {
  it('accepts the legacy manifest.json + skill/ layout', async () => {
    const archive = skillArchive(LEGACY)
    const summary = await inspect(archive)
    expect(summary.layout).toBe('legacy')
    expect(summary.packageId).toBe(LEGACY.packageId)
    expect(summary.versionId).toBe(LEGACY.versionId)
    expect(summary.name).toBe('demo')
    expect(summary.archiveSha256).toBe(sha256Hex(archive))
    expect(summary.compressedBytes).toBe(archive.length)
    expect((summary.manifest as { files: unknown[] }).files).toHaveLength(2)
  })

  it('accepts the bundle layout with plugin.json and per-skill digests', async () => {
    const summary = await inspect(bundleArchive(BUNDLE))
    expect(summary.layout).toBe('bundle')
    expect(summary.name).toBe('demo-bundle')
    expect(summary.digest).toMatch(/^[a-f0-9]{64}$/)
    expect((summary.manifest as { skills: unknown[] }).skills).toHaveLength(2)
  })

  it('accepts CRLF text whose identity digest normalizes line endings', async () => {
    const summary = await inspect(
      skillArchive({
        ...LEGACY,
        files: skillFiles([{ path: 'notes.txt', bytes: Buffer.from('one\r\ntwo\r\n', 'utf8') }])
      })
    )
    expect(summary.layout).toBe('legacy')
  })

  it('refuses a gzip stream that is not gzip at all', async () => {
    expect(await refusal(Buffer.from('definitely not a gzip stream'))).toBe('gzip_invalid')
  })

  it('refuses a truncated archive without an end marker', async () => {
    const archive = skillArchive({
      ...LEGACY,
      mutate: (tar) => tar.subarray(0, tar.length - TAR_END.length)
    })
    expect(await refusal(archive)).toBe('tar_truncated')
  })

  it('refuses a decompression bomb before buffering it', async () => {
    const bomb = skillArchive({
      ...LEGACY,
      mutate: (tar) => Buffer.concat([tar, Buffer.alloc(90 * 1024 * 1024)])
    })
    expect(await refusal(bomb)).toBe('expanded_size_limit')
  })

  it('refuses a trailing non-zero block after the end marker', async () => {
    const archive = skillArchive({
      ...LEGACY,
      mutate: (tar) =>
        Buffer.concat([tar, rawTar([{ path: 'skill/extra.txt', bytes: Buffer.from('extra') }])])
    })
    expect(await refusal(archive)).toBe('tar_trailing_data')
  })

  const hostile: readonly { name: string; archive: Buffer; reason: string }[] = [
    {
      name: 'an absolute path',
      archive: rawLegacy([{ path: '/etc/passwd', bytes: Buffer.from('root') }]),
      reason: 'path_invalid'
    },
    {
      name: 'a parent-directory escape',
      archive: rawLegacy([{ path: 'skill/../../escape', bytes: Buffer.from('x') }]),
      reason: 'path_invalid'
    },
    {
      name: 'a symbolic link entry',
      archive: rawLegacy([
        { path: 'skill/SKILL.md', type: '2', bytes: Buffer.from('SKILL.md') }
      ]),
      reason: 'tar_entry_type_invalid'
    },
    {
      name: 'a hard-link entry',
      archive: rawLegacy([{ path: 'skill/SKILL.md', type: '1', bytes: Buffer.from('') }]),
      reason: 'tar_entry_type_invalid'
    },
    {
      name: 'a directory entry',
      archive: rawLegacy([{ path: 'skill/SKILL.md', type: '5', bytes: Buffer.from('') }]),
      reason: 'tar_entry_type_invalid'
    },
    {
      name: 'a path deeper than 16 segments',
      archive: skillArchive({
        ...LEGACY,
        files: skillFiles([{ path: `${'a/'.repeat(16)}file.txt`, bytes: Buffer.from('deep') }])
      }),
      reason: 'path_invalid'
    },
    {
      name: 'a manifest path longer than 1024 bytes',
      archive: skillArchive({
        ...LEGACY,
        files: skillFiles([
          { path: `${'a'.repeat(300)}/${'b'.repeat(300)}/${'c'.repeat(300)}/${'d'.repeat(200)}`, bytes: Buffer.from('x') }
        ])
      }),
      reason: 'manifest_invalid'
    },
    {
      name: 'a file larger than 4 MiB',
      archive: skillArchive({
        ...LEGACY,
        files: skillFiles([{ path: 'big.bin', bytes: Buffer.alloc(4 * 1024 * 1024 + 1) }])
      }),
      reason: 'manifest_invalid'
    },
    {
      name: 'a missing SKILL.md',
      archive: skillArchive({
        ...LEGACY,
        files: [{ path: 'README.md', bytes: Buffer.from('# no skill\n') }]
      }),
      reason: 'skill_markdown_missing'
    },
    {
      name: 'a case-folded duplicate path',
      archive: skillArchive({
        ...LEGACY,
        files: skillFiles([
          { path: 'README.md', bytes: Buffer.from('one') },
          { path: 'readme.md', bytes: Buffer.from('two') }
        ])
      }),
      reason: 'path_collision'
    },
    {
      name: 'a manifest that lies about a file size',
      // The manifest declares the 7-byte SKILL.md; the tar carries a longer file in that slot.
      archive: rawLegacy([{ path: 'skill/SKILL.md', bytes: Buffer.from('more than declared') }]),
      reason: 'file_size_mismatch'
    },
    {
      name: 'an extra file the manifest never declared',
      archive: skillArchive({
        ...LEGACY,
        mutate: (tar) =>
          Buffer.concat([
            tar.subarray(0, tar.length - TAR_END.length),
            rawTar([{ path: 'skill/undeclared.txt', bytes: Buffer.from('extra') }]),
            TAR_END
          ])
      }),
      reason: 'tar_trailing_entry'
    },
    {
      name: 'a bundle manifest whose plugin.json disagrees',
      archive: bundleArchive({ ...BUNDLE, pluginVersion: 'other-version' }),
      reason: 'plugin_manifest_inconsistent'
    }
  ]

  it.each(hostile)('refuses $name', async ({ archive, reason }) => {
    expect(await refusal(archive)).toBe(reason)
  })

  it('refuses a tampered package digest', async () => {
    const archive = skillArchive(LEGACY)
    const summary = await inspect(archive)
    const digest = (summary.manifest as { packageDigest: string }).packageDigest
    const tar = skillArchive({
      ...LEGACY,
      mutate: (raw) =>
        Buffer.from(raw.toString('latin1').replace(digest, '0'.repeat(64)), 'latin1')
    })
    expect(await refusal(tar)).toBe('digest_mismatch')
  })

  it('refuses a manifest whose declared id is not an id', async () => {
    const manifest = legacyManifest({ ...LEGACY, packageId: 'not a valid id' })
    const archive = gzip(
      Buffer.concat([
        rawTar([{ path: 'manifest.json', bytes: Buffer.from(JSON.stringify(manifest)) }]),
        TAR_END
      ])
    )
    expect(await refusal(archive)).toBe('manifest_invalid')
  })
})

describe('validateSkillPath', () => {
  it.each(['', '/abs', 'a\\b', 'a\0b', 'a/../b', 'a/./b', 'a//b', 'a:b', 'a/b ', 'CON/x'])(
    'refuses %j',
    (path) => {
      expect(() => validateSkillPath(path)).toThrow(SkillManifestRefusal)
    }
  )

  it('accepts an ordinary relative path', () => {
    expect(() => validateSkillPath('scripts/run.sh')).not.toThrow()
  })
})
