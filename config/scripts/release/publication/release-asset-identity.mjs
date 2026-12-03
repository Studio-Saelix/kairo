// Verification-time asset checks. Manifests need yaml, so this module stays in the build/verify
// path and is not imported by the dependency-free publisher.
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { parse } from 'yaml'
import {
  hashReleaseAssets,
  requiredLinuxAssetNames,
  versionFromTag
} from './release-asset-inventory.mjs'

export {
  requiredLinuxAssetNames,
  sameAssetIdentity,
  versionFromTag
} from './release-asset-inventory.mjs'

async function sha512(file) {
  return createHash('sha512')
    .update(await readFile(file))
    .digest('base64')
}

export function parseSha256Sums(text) {
  const entries = new Map()
  for (const line of (text ?? '').split(/\r?\n/)) {
    if (!line.trim()) {
      continue
    }
    const match = /^([0-9a-f]{64}) [ *](.+)$/.exec(line)
    if (!match) {
      throw new Error(`malformed SHA256SUMS line: ${line}`)
    }
    if (entries.has(match[2])) {
      throw new Error(`duplicate SHA256SUMS entry: ${match[2]}`)
    }
    entries.set(match[2], match[1])
  }
  return entries
}

function entryFilename(entry) {
  const value = String(entry?.url ?? entry?.path ?? '')
  return path.posix.basename(value)
}

async function validateManifest({ directory, name, tag }) {
  const manifest = parse(await readFile(path.join(directory, name), 'utf8'))
  const version = versionFromTag(tag)
  if (String(manifest?.version ?? '') !== version) {
    throw new Error(`${name} names version ${manifest?.version}, expected ${version}`)
  }
  const entries = Array.isArray(manifest?.files) ? manifest.files : []
  if (entries.length === 0) {
    throw new Error(`${name} lists no files`)
  }
  const listed = new Set()
  for (const entry of entries) {
    const filename = entryFilename(entry)
    listed.add(filename)
    const file = path.join(directory, filename)
    let info
    try {
      info = await stat(file)
    } catch {
      throw new Error(`${name} lists ${filename}, which is not in the release`)
    }
    if (entry.sha512 && (await sha512(file)) !== entry.sha512) {
      throw new Error(`${filename}: manifest sha512 does not match the release bytes`)
    }
    if (entry.size !== undefined && Number(entry.size) !== info.size) {
      throw new Error(`${filename}: manifest size does not match the release bytes`)
    }
  }
  const arch = name === 'latest-linux-arm64.yml' ? 'arm64' : 'amd64'
  const expected = [
    name === 'latest-linux-arm64.yml' ? 'kairo-linux-arm64.AppImage' : 'kairo-linux.AppImage',
    `kairo_${version}_${arch}.deb`
  ]
  for (const filename of expected) {
    if (!listed.has(filename)) {
      throw new Error(`${name} does not list required ${filename}`)
    }
  }
  return { name, files: [...listed].sort() }
}

export async function verifyReleaseAssets({ directory, tag }) {
  const identity = await hashReleaseAssets({ directory, tag })
  const present = new Set(identity.assets.map((asset) => asset.name))

  const manifests = []
  for (const name of ['latest-linux.yml', 'latest-linux-arm64.yml']) {
    manifests.push(await validateManifest({ directory, name, tag }))
  }

  const sums = parseSha256Sums(await readFile(path.join(directory, 'SHA256SUMS'), 'utf8'))
  const checked = new Set()
  for (const [filename, expected] of sums) {
    if (!present.has(filename)) {
      throw new Error(`SHA256SUMS names ${filename}, which is not in the release`)
    }
    const actual = createHash('sha256')
      .update(await readFile(path.join(directory, filename)))
      .digest('hex')
    if (actual !== expected) {
      throw new Error(`${filename}: SHA256SUMS does not match the release bytes`)
    }
    checked.add(filename)
  }
  for (const name of requiredLinuxAssetNames(tag)) {
    if (name !== 'SHA256SUMS' && !checked.has(name)) {
      throw new Error(`SHA256SUMS does not cover ${name}`)
    }
  }

  return identity
}
