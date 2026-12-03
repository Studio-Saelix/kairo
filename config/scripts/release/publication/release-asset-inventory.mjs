// Dependency-free release asset identity. The publisher uses this on a fresh runner, so it must not
// pull in the application's yaml module or any other runtime dependency.
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'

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

export async function sha256File(file) {
  return createHash('sha256')
    .update(await readFile(file))
    .digest('hex')
}

export async function hashReleaseAssets({ directory, tag }) {
  const version = versionFromTag(tag)
  const assets = []
  for (const name of requiredLinuxAssetNames(tag)) {
    const file = path.join(directory, name)
    let info
    try {
      info = await stat(file)
    } catch {
      throw new Error(`missing required release asset ${name}`)
    }
    if (info.size === 0) {
      throw new Error(`release asset ${name} is empty`)
    }
    assets.push({ name, size: info.size, sha256: await sha256File(file) })
  }
  return { tag, version, assets }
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
