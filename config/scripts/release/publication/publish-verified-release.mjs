#!/usr/bin/env node
// Flips a verified draft release live. Publication carries the immutable release commit, the exact
// release and asset identity from verification, re-checks the bytes on every retry, and never moves
// the latest pointer backwards. An already published release is left untouched.
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  requiredLinuxAssetNames,
  sameAssetIdentity,
  verifyReleaseAssets
} from './release-asset-identity.mjs'

const API_VERSION = '2022-11-28'

export { requiredLinuxAssetNames }

export function missingReleaseAssets(release, tag) {
  const assets = new Map((release?.assets ?? []).map((asset) => [asset.name, asset]))
  return requiredLinuxAssetNames(tag).filter((name) => {
    const asset = assets.get(name)
    return !asset || asset.state !== 'uploaded' || asset.size === 0
  })
}

function versionParts(tag) {
  const match = /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag ?? '')
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
}

export function isOlderRelease(tag, otherTag) {
  const left = versionParts(tag)
  const right = versionParts(otherTag)
  if (!left || !right) {
    return false
  }
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) {
      return left[index] < right[index]
    }
  }
  return false
}

export function latestPublishedTag(releases, currentTag) {
  return (releases ?? [])
    .filter(
      (release) =>
        release?.draft === false &&
        release?.prerelease !== true &&
        typeof release?.tag_name === 'string' &&
        release.tag_name !== currentTag
    )
    .map((release) => release.tag_name)
    .filter((tag) => versionParts(tag))
    .sort((left, right) => (isOlderRelease(left, right) ? -1 : isOlderRelease(right, left) ? 1 : 0))
    .at(-1)
}

function githubHeaders(token) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': API_VERSION
  }
}

async function githubJson(fetchImpl, url, token, options = {}) {
  const response = await fetchImpl(url, {
    ...options,
    headers: { ...githubHeaders(token), ...options.headers }
  })
  if (!response.ok) {
    const body = await response.text().catch(() => '')
    throw new Error(
      `GitHub request failed ${response.status} ${response.statusText}: ${body.slice(0, 300)}`
    )
  }
  return response.json()
}

async function fetchReleases(repo, token, fetchImpl) {
  const releases = await githubJson(
    fetchImpl,
    `https://api.github.com/repos/${repo}/releases?per_page=100`,
    token
  )
  if (!Array.isArray(releases)) {
    throw new Error(`GitHub releases response for ${repo} was not an array`)
  }
  return releases
}

function assertVerification(verification, { tag, releaseSha }) {
  if (!verification || typeof verification !== 'object') {
    throw new Error('a verification record is required to publish')
  }
  if (verification.tag !== tag) {
    throw new Error(`verification record is for ${verification.tag}, not ${tag}`)
  }
  if (verification.releaseSha !== releaseSha) {
    throw new Error(
      `verification record is for commit ${verification.releaseSha}, not ${releaseSha}`
    )
  }
  if (!Number.isInteger(verification.releaseId)) {
    throw new Error('verification record has no release id')
  }
  if (!Array.isArray(verification.assets) || verification.assets.length === 0) {
    throw new Error('verification record has no asset identity')
  }
}

function assertReleaseAssetMetadata(release, verification) {
  const actual = new Map((release.assets ?? []).map((asset) => [asset.name, asset]))
  for (const expected of verification.releaseAssets ?? []) {
    const asset = actual.get(expected.name)
    if (!asset || asset.state !== 'uploaded' || Number(asset.size) !== Number(expected.size)) {
      throw new Error(`release asset ${expected.name} changed after verification`)
    }
    if (expected.id !== undefined && Number(asset.id) !== Number(expected.id)) {
      throw new Error(`release asset ${expected.name} has a different id after verification`)
    }
    if (expected.updated_at && asset.updated_at !== expected.updated_at) {
      throw new Error(`release asset ${expected.name} was replaced after verification`)
    }
  }
}

export async function publishVerifiedRelease({
  repo,
  tag,
  releaseSha,
  verification,
  assetDir,
  token,
  fetchImpl = fetch,
  log = console.log
}) {
  if (!repo) {
    throw new Error('repo is required')
  }
  if (!tag || !/^v\d+\.\d+\.\d+$/.test(tag)) {
    throw new Error(`tag must be vX.Y.Z, found ${tag ?? ''}`)
  }
  if (!releaseSha) {
    throw new Error('releaseSha is required')
  }
  if (!token) {
    throw new Error('token is required')
  }
  assertVerification(verification, { tag, releaseSha })

  if (assetDir) {
    const actual = await verifyReleaseAssets({ directory: assetDir, tag })
    if (!sameAssetIdentity(verification.assets, actual.assets)) {
      throw new Error(`release assets in ${assetDir} do not match the verification record`)
    }
  }

  const releases = await fetchReleases(repo, token, fetchImpl)
  const matches = releases.filter((release) => release?.tag_name === tag)
  if (matches.length === 0) {
    throw new Error(`release ${tag} was not found in the draft-aware releases list`)
  }
  if (matches.length > 1) {
    throw new Error(`release ${tag} matched more than one GitHub release`)
  }

  const release = matches[0]
  if (release.id !== verification.releaseId) {
    throw new Error(
      `release ${tag} has id ${release.id}, not the verified id ${verification.releaseId}`
    )
  }
  if (release.draft !== true) {
    log(`[release-publish] ${tag} is already published; leaving it unchanged.`)
    return { tag, published: false, alreadyPublished: true }
  }

  const missing = missingReleaseAssets(release, tag)
  if (missing.length > 0) {
    throw new Error(`draft release ${tag} is missing required assets: ${missing.join(', ')}`)
  }
  assertReleaseAssetMetadata(release, verification)

  const latest = latestPublishedTag(releases, tag)
  const makeLatest = latest ? !isOlderRelease(tag, latest) : true
  if (!makeLatest) {
    log(`[release-publish] ${tag} is older than ${latest}; not moving the latest pointer.`)
  }
  const publishedRelease = await githubJson(
    fetchImpl,
    `https://api.github.com/repos/${repo}/releases/${release.id}`,
    token,
    {
      method: 'PATCH',
      body: JSON.stringify({
        draft: false,
        prerelease: false,
        make_latest: makeLatest ? 'true' : 'false'
      })
    }
  )
  if (publishedRelease?.draft !== false || publishedRelease?.tag_name !== tag) {
    throw new Error(`release ${tag} did not become public`)
  }
  log(`[release-publish] published verified release ${tag} at ${releaseSha}.`)
  return { tag, published: true, alreadyPublished: false, releaseSha }
}

function parseArguments(argv) {
  const options = {}
  for (let index = 0; index < argv.length; index += 1) {
    switch (argv[index]) {
      case '--tag':
        options.tag = argv[++index]
        break
      case '--release-sha':
        options.releaseSha = argv[++index]
        break
      case '--verification-file':
        options.verificationFile = argv[++index]
        break
      case '--asset-dir':
        options.assetDir = argv[++index]
        break
      default:
        throw new Error(`unknown argument: ${argv[index]}`)
    }
  }
  return options
}

async function main() {
  const { readFile } = await import('node:fs/promises')
  const options = parseArguments(process.argv.slice(2))
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN
  const repo = process.env.GITHUB_REPOSITORY || 'Studio-Saelix/kairo'
  const verification = JSON.parse(await readFile(options.verificationFile, 'utf8'))
  const result = await publishVerifiedRelease({ repo, token, verification, ...options })
  if (process.env.GITHUB_OUTPUT) {
    const { appendFileSync } = await import('node:fs')
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `published=${result.published}\nalready_published=${result.alreadyPublished}\n`
    )
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`[release-publish] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  })
}
