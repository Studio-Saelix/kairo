#!/usr/bin/env node
// Flips a verified draft release live. A published release is never touched, so rerunning the
// workflow after publication is a no-op instead of a mutation or a failure.
import process from 'node:process'
import { pathToFileURL } from 'node:url'

const API_VERSION = '2022-11-28'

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

export function missingReleaseAssets(release, tag) {
  const assets = new Map((release?.assets ?? []).map((asset) => [asset.name, asset]))
  return requiredLinuxAssetNames(tag).filter((name) => {
    const asset = assets.get(name)
    return !asset || asset.state !== 'uploaded' || asset.size === 0
  })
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

export async function publishVerifiedRelease({
  repo,
  tag,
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
  if (!token) {
    throw new Error('token is required')
  }

  const matches = (await fetchReleases(repo, token, fetchImpl)).filter(
    (release) => release?.tag_name === tag
  )
  if (matches.length === 0) {
    throw new Error(`release ${tag} was not found in the draft-aware releases list`)
  }
  if (matches.length > 1) {
    throw new Error(`release ${tag} matched more than one GitHub release`)
  }

  const release = matches[0]
  if (!Number.isInteger(release.id)) {
    throw new Error(`release ${tag} is missing a GitHub release id`)
  }
  if (release.draft !== true) {
    log(`[release-publish] ${tag} is already published; leaving it unchanged.`)
    return { tag, published: false, alreadyPublished: true }
  }

  const missing = missingReleaseAssets(release, tag)
  if (missing.length > 0) {
    throw new Error(`draft release ${tag} is missing required assets: ${missing.join(', ')}`)
  }

  const publishedRelease = await githubJson(
    fetchImpl,
    `https://api.github.com/repos/${repo}/releases/${release.id}`,
    token,
    {
      method: 'PATCH',
      body: JSON.stringify({ draft: false, prerelease: false, make_latest: 'true' })
    }
  )
  if (publishedRelease?.draft !== false || publishedRelease?.tag_name !== tag) {
    throw new Error(`release ${tag} did not become public`)
  }
  log(`[release-publish] published verified release ${tag}.`)
  return { tag, published: true, alreadyPublished: false }
}

async function main() {
  const tag = process.argv[2]
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN
  const repo = process.env.GITHUB_REPOSITORY || 'Studio-Saelix/kairo'
  const result = await publishVerifiedRelease({ repo, tag, token })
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
