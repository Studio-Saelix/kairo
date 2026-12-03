// Publication trusts bytes, not names. This validates the manifests, every listed hash, SHA256SUMS
// and the required asset set, and returns the identity the publisher verifies again on a retry.
import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { parse } from 'yaml'

export function requiredLinuxAssetNames(tag) {
  const version = tag.replace(/^v/, '')
  return [
    'kairo-linux.AppImage',
    'kairo-linux.AppImage.sig',
    'kairo-linux-arm64.AppImage',
    'kairo-linux-arm64.AppImage.sig',
    `kairo_${version}_amd64.deb`,
    `kairo_${version}_amd64.deb.sig`,
    `kairo_${version}_arm64.deb`,
    `kairo_${version}_arm64.deb.sig`,
    'latest-linux.yml',
    'latest-linux-arm64.yml',
    'SHA256SUMS'
  ]
}

export function versionFromTag(tag) {
  if (!/^v\d+\.\d+\.\d+$/.test(tag ?? '')) {
    throw new Error(`tag must be vX.Y.Z, found ${tag ?? ''}`)
  }
  return tag.slice(1)
}

async function sha256(file) {
  return createHash('sha256')
    .update(await readFile(file))
    .digest('hex')
}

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

function manifestArtifacts(manifest) {
  return Array.isArray(manifest?.files) ? manifest.files : []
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
  const entries = manifestArtifacts(manifest)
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
  const suffix = name === 'latest-linux-arm64.yml' ? 'arm64' : ''
  const expected = [
    suffix ? 'kairo-linux-arm64.AppImage' : 'kairo-linux.AppImage',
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
  const version = versionFromTag(tag)
  const required = requiredLinuxAssetNames(tag)
  const present = new Set(await readdir(directory))
  for (const name of required) {
    if (!present.has(name)) {
      throw new Error(`missing required release asset ${name}`)
    }
    const info = await stat(path.join(directory, name))
    if (info.size === 0) {
      throw new Error(`release asset ${name} is empty`)
    }
  }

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
    const actual = await sha256(path.join(directory, filename))
    if (actual !== expected) {
      throw new Error(`${filename}: SHA256SUMS does not match the release bytes`)
    }
    checked.add(filename)
  }
  for (const name of required) {
    if (name !== 'SHA256SUMS' && !checked.has(name)) {
      throw new Error(`SHA256SUMS does not cover ${name}`)
    }
  }

  const assets = []
  for (const name of required) {
    const file = path.join(directory, name)
    assets.push({
      name,
      size: (await stat(file)).size,
      sha256: await sha256(file)
    })
  }
  return { tag, version, assets, manifests }
}

export function sameAssetIdentity(expected, actual) {
  if (!Array.isArray(expected) || !Array.isArray(actual)) {
    return false
  }
  const left = [...expected].sort((a, b) => a.name.localeCompare(b.name))
  const right = [...actual].sort((a, b) => a.name.localeCompare(b.name))
  if (left.length !== right.length) {
    return false
  }
  return left.every(
    (asset, index) =>
      asset.name === right[index].name &&
      Number(asset.size) === Number(right[index].size) &&
      asset.sha256 === right[index].sha256
  )
}
