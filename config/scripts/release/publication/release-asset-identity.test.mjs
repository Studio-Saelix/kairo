import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  parseSha256Sums,
  requiredLinuxAssetNames,
  sameAssetIdentity,
  verifyReleaseAssets
} from './release-asset-identity.mjs'

const tag = 'v0.1.1'
const directories = []

function writeFixture() {
  const directory = mkdtempSync(join(tmpdir(), 'kairo-assets-'))
  directories.push(directory)
  const files = new Map()
  for (const name of requiredLinuxAssetNames(tag)) {
    if (!name.endsWith('.yml') && name !== 'SHA256SUMS') {
      files.set(name, `${name} bytes\n`)
    }
  }
  const describe = (name) => {
    const content = files.get(name)
    return {
      url: name,
      size: Buffer.byteLength(content),
      sha512: createHash('sha512').update(content).digest('base64')
    }
  }
  files.set(
    'latest-linux.yml',
    JSON.stringify({
      version: '0.1.1',
      files: [describe('kairo-linux.AppImage'), describe('kairo_0.1.1_amd64.deb')]
    })
  )
  files.set(
    'latest-linux-arm64.yml',
    JSON.stringify({
      version: '0.1.1',
      files: [describe('kairo-linux-arm64.AppImage'), describe('kairo_0.1.1_arm64.deb')]
    })
  )
  for (const [name, content] of files) {
    writeFileSync(join(directory, name), content)
  }
  const sums = [...files.entries()]
    .map(([name, content]) => `${createHash('sha256').update(content).digest('hex')}  ${name}`)
    .join('\n')
  writeFileSync(join(directory, 'SHA256SUMS'), `${sums}\n`)
  return { directory, files }
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('records the exact identity only when manifests, hashes and SHA256SUMS agree', async () => {
  const { directory, files } = writeFixture()
  const identity = await verifyReleaseAssets({ directory, tag })
  expect(identity.tag).toBe(tag)
  expect(identity.version).toBe('0.1.1')
  expect(identity.assets).toHaveLength(requiredLinuxAssetNames(tag).length)
  expect(identity.assets.find((asset) => asset.name === 'kairo-linux.AppImage')?.sha256).toBe(
    createHash('sha256').update(files.get('kairo-linux.AppImage')).digest('hex')
  )
  expect(sameAssetIdentity(identity.assets, identity.assets)).toBe(true)
  expect(
    sameAssetIdentity(identity.assets, [
      { ...identity.assets[0], sha256: '0'.repeat(64) },
      ...identity.assets.slice(1)
    ])
  ).toBe(false)
})

it('rejects a manifest that names another version', async () => {
  const { directory, files } = writeFixture()
  writeFileSync(
    join(directory, 'latest-linux.yml'),
    JSON.stringify({
      version: '9.9.9',
      files: [
        {
          url: 'kairo-linux.AppImage',
          size: Buffer.byteLength(files.get('kairo-linux.AppImage')),
          sha512: createHash('sha512').update(files.get('kairo-linux.AppImage')).digest('base64')
        },
        {
          url: 'kairo_0.1.1_amd64.deb',
          size: Buffer.byteLength(files.get('kairo_0.1.1_amd64.deb')),
          sha512: createHash('sha512').update(files.get('kairo_0.1.1_amd64.deb')).digest('base64')
        }
      ]
    })
  )
  await expect(verifyReleaseAssets({ directory, tag })).rejects.toThrow(/names version/)
})

it('rejects a changed byte that SHA256SUMS still describes by name', async () => {
  const { directory } = writeFixture()
  writeFileSync(join(directory, 'kairo-linux.AppImage'), 'changed after checksums\n')
  await expect(verifyReleaseAssets({ directory, tag })).rejects.toThrow(
    /SHA256SUMS does not match|sha512/
  )
})

it('rejects malformed or duplicate checksum lines', () => {
  expect(() => parseSha256Sums('not a checksum\n')).toThrow(/malformed/)
  const line = `${'a'.repeat(64)}  file\n`
  expect(() => parseSha256Sums(`${line}${line}`)).toThrow(/duplicate/)
})
