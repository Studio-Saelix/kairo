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

const files = skillFiles('demo', [{ path: 'README.md', bytes: Buffer.from('# readme\n', 'utf8') }])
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
    { id: 'skill-a', name: 'alpha', description: 'alpha', files: skillFiles('alpha') },
    {
      id: 'skill-b',
      name: 'beta',
      description: 'beta',
      files: skillFiles('beta', [
        { path: 'scripts/run.sh', bytes: Buffer.from('#!/bin/sh\necho hi\n'), executable: true }
      ])
    }
  ]
}

const ONE_FILE = { path: 'SKILL.md', bytes: Buffer.from('---\nname: demo\n---\n\n# demo\n') }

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
        files: skillFiles('demo', [
          { path: 'notes.txt', bytes: Buffer.from('one\r\ntwo\r\n', 'utf8') }
        ])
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
      archive: rawLegacy([{ path: 'skill/SKILL.md', type: '2', bytes: Buffer.from('SKILL.md') }]),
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
        files: skillFiles('demo', [
          { path: `${'a/'.repeat(16)}file.txt`, bytes: Buffer.from('deep') }
        ])
      }),
      reason: 'path_invalid'
    },
    {
      name: 'a manifest path longer than 1024 bytes',
      archive: skillArchive({
        ...LEGACY,
        files: skillFiles('demo', [
          {
            path: `${'a'.repeat(300)}/${'b'.repeat(300)}/${'c'.repeat(300)}/${'d'.repeat(200)}`,
            bytes: Buffer.from('x')
          }
        ])
      }),
      reason: 'manifest_invalid'
    },
    {
      name: 'a file larger than 4 MiB',
      archive: skillArchive({
        ...LEGACY,
        files: skillFiles('demo', [{ path: 'big.bin', bytes: Buffer.alloc(4 * 1024 * 1024 + 1) }])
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
        files: skillFiles('demo', [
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
      mutate: (raw) => Buffer.from(raw.toString('latin1').replace(digest, '0'.repeat(64)), 'latin1')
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

  it('refuses a tar name with non-zero bytes after its NUL', async () => {
    const archive = rawLegacy([
      {
        path: 'skill/SKILL.md',
        nameOverride: Buffer.from('skill/SKILL.md\0junk', 'latin1'),
        bytes: ONE_FILE.bytes
      }
    ])
    expect(await refusal(archive)).toBe('tar_field_padding_invalid')
    const longPath = `skill/${'a'.repeat(95)}`
    const prefixed = rawLegacy([
      {
        path: longPath,
        prefixOverride: Buffer.from('skill\0junk', 'latin1'),
        bytes: Buffer.from('x')
      }
    ])
    expect(await refusal(prefixed)).toBe('tar_field_padding_invalid')
  })

  it('refuses a backslash in a tar entry path', async () => {
    expect(await refusal(rawLegacy([{ path: 'skill/SKILL\\md', bytes: ONE_FILE.bytes }]))).toBe(
      'path_invalid'
    )
  })

  it('refuses a path over 1024 bytes even when it has fewer characters', async () => {
    const multibyte = 'é'.repeat(600)
    const archive = skillArchive({
      ...LEGACY,
      files: skillFiles('demo', [{ path: multibyte, bytes: Buffer.from('x') }])
    })
    expect(await refusal(archive)).toBe('path_invalid')
  })

  it('refuses an exactly duplicated tar entry', async () => {
    const second = { path: 'ZZZ.txt', bytes: Buffer.from('last') }
    const manifest = legacyManifest({ ...LEGACY, files: [ONE_FILE, second] })
    const archive = gzip(
      Buffer.concat([
        rawTar([
          { path: 'manifest.json', bytes: Buffer.from(JSON.stringify(manifest)) },
          { path: 'skill/SKILL.md', bytes: ONE_FILE.bytes },
          { path: 'skill/SKILL.md', bytes: ONE_FILE.bytes },
          { path: 'skill/ZZZ.txt', bytes: second.bytes }
        ]),
        TAR_END
      ])
    )
    expect(await refusal(archive)).toBe('path_collision')
  })

  it('refuses a device entry and a link with descendants', async () => {
    const device = rawLegacy([{ path: 'skill/SKILL.md', type: '3', bytes: Buffer.from('') }])
    expect(await refusal(device)).toBe('tar_entry_type_invalid')
    const linkWithDescendant = rawLegacy([
      { path: 'skill/SKILL.md', type: '2', bytes: Buffer.from('target') },
      { path: 'skill/SKILL.md/inner', bytes: Buffer.from('x') }
    ])
    expect(await refusal(linkWithDescendant)).toBe('tar_entry_type_invalid')
  })

  it('refuses a gzip stream with a forged ISIZE trailer', async () => {
    const archive = skillArchive(LEGACY)
    const forged = Buffer.from(archive)
    const last = forged.length - 4
    forged[last] = (forged[last] ?? 0) ^ 0xff
    expect(await refusal(forged)).toBe('gzip_invalid')
  })

  it('refuses a manifest whose file sha256 does not match the bytes', async () => {
    const manifest = legacyManifest({ ...LEGACY, files: [ONE_FILE] }) as {
      files: { sha256: string }[]
    }
    manifest.files[0]!.sha256 = '0'.repeat(64)
    const archive = gzip(
      Buffer.concat([
        rawTar([
          { path: 'manifest.json', bytes: Buffer.from(JSON.stringify(manifest)) },
          { path: 'skill/SKILL.md', bytes: ONE_FILE.bytes }
        ]),
        TAR_END
      ])
    )
    expect(await refusal(archive)).toBe('file_identity_mismatch')
  })

  it('refuses an archive missing a declared file', async () => {
    const second = { path: 'ZZZ.txt', bytes: Buffer.from('last') }
    const manifest = legacyManifest({ ...LEGACY, files: [ONE_FILE, second] })
    const archive = gzip(
      Buffer.concat([
        rawTar([
          { path: 'manifest.json', bytes: Buffer.from(JSON.stringify(manifest)) },
          { path: 'skill/SKILL.md', bytes: ONE_FILE.bytes }
        ]),
        TAR_END
      ])
    )
    expect(await refusal(archive)).toBe('tar_trailing_entry')
  })

  it('refuses duplicate skill ids and duplicate skill names', async () => {
    const shared = { id: 'same-id', name: 'alpha', files: skillFiles('alpha') }
    expect(
      await refusal(
        bundleArchive({
          packageId: 'dupe-ids',
          versionId: 'dupe-ids-1',
          bundleName: 'dupe-ids',
          skills: [shared, { ...shared, name: 'beta', files: skillFiles('beta') }]
        })
      )
    ).toBe('skill_collision')
    expect(
      await refusal(
        bundleArchive({
          packageId: 'dupe-names',
          versionId: 'dupe-names-1',
          bundleName: 'dupe-names',
          skills: [
            { id: 'one', name: 'alpha', files: skillFiles('alpha') },
            { id: 'two', name: 'alpha', files: skillFiles('alpha') }
          ]
        })
      )
    ).toBe('skill_order_invalid')
  })

  it('requires SKILL.md to declare the manifest skill name in both layouts', async () => {
    const legacy = skillArchive({
      ...LEGACY,
      files: skillFiles('another-name', [{ path: 'README.md', bytes: Buffer.from('x') }])
    })
    expect(await refusal(legacy)).toBe('skill_markdown_name_mismatch')
    const bundle = bundleArchive({
      ...BUNDLE,
      skills: [{ id: 'skill-a', name: 'alpha', files: skillFiles('beta') }]
    })
    expect(await refusal(bundle)).toBe('skill_markdown_name_mismatch')
  })

  it('refuses OS metadata entries and reserved skill names', async () => {
    const metadata = skillArchive({
      ...LEGACY,
      files: skillFiles('demo', [{ path: '._SKILL.md', bytes: Buffer.from('x') }])
    })
    expect(await refusal(metadata)).toBe('path_invalid')
    const reserved = skillArchive({
      ...LEGACY,
      name: 'con',
      files: skillFiles('con')
    })
    expect(await refusal(reserved)).toBe('skill_name_invalid')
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

  it('resolves SKILL.md names exactly as discovery does and refuses duplicates', async () => {
    const quoted = skillArchive({
      ...LEGACY,
      files: [{ path: 'SKILL.md', bytes: Buffer.from('---\nname: "  demo  "\n---\n') }]
    })
    expect((await inspect(quoted)).name).toBe('demo')

    const headingFallback = skillArchive({
      ...LEGACY,
      files: [{ path: 'SKILL.md', bytes: Buffer.from('---\nname:\n---\n\n# demo\n') }]
    })
    expect((await inspect(headingFallback)).name).toBe('demo')

    const empty = skillArchive({
      ...LEGACY,
      files: [{ path: 'SKILL.md', bytes: Buffer.from('---\nname: ""\n---\n') }]
    })
    expect(await refusal(empty)).toBe('skill_markdown_name_mismatch')

    const duplicate = skillArchive({
      ...LEGACY,
      files: [{ path: 'SKILL.md', bytes: Buffer.from('---\nname: demo\nname: other\n---\n') }]
    })
    expect(await refusal(duplicate)).toBe('skill_markdown_name_duplicate')
  })

  it('refuses a legacy package name the package grammar cannot store', async () => {
    const trailingHyphen = skillArchive({
      ...LEGACY,
      name: 'legacy-',
      files: skillFiles('legacy-')
    })
    expect(await refusal(trailingHyphen)).toBe('package_name_invalid')
    const dottedLegacy = skillArchive({
      ...LEGACY,
      name: 'legacy.name',
      files: skillFiles('legacy.name')
    })
    expect(await refusal(dottedLegacy)).toBe('manifest_invalid')
  })
})
