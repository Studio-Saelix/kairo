#!/usr/bin/env node
// Generates src/shared/content-feeds/changelog.json from this repository's GitHub release notes.
// Release notes stay the source of truth; the tracked JSON is what the app reads.
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

const REPO_ROOT = path.join(import.meta.dirname, '../../..')
const PACKAGE_PATH = path.join(REPO_ROOT, 'package.json')
const DEFAULT_OUTPUT = path.join(REPO_ROOT, 'src/shared/content-feeds/changelog.json')
const MAX_ENTRIES = 100
const MAX_TITLE_LENGTH = 200
const MAX_DESCRIPTION_LENGTH = 4000
// Must stay under the client's 256 KiB cap for the whole serialized feed.
export const MAX_OUTPUT_BYTES = 256 * 1024
const RELEASES_TIMEOUT_MS = 15_000
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

export function repositoryCoordinates() {
  const pkg = JSON.parse(readFileSync(PACKAGE_PATH, 'utf8'))
  const homepage = new URL(pkg.homepage)
  if (homepage.protocol !== 'https:' || homepage.host !== 'github.com') {
    throw new Error('package.json homepage must be a GitHub repository URL')
  }
  const [owner, repo] = homepage.pathname.split('/').filter(Boolean)
  if (!owner || !repo) {
    throw new Error('package.json homepage must name a repository')
  }
  return {
    owner,
    repo,
    webUrl: `${homepage.origin}/${owner}/${repo}`,
    rawPrefix: `https://raw.githubusercontent.com/${owner}/${repo}/`
  }
}

export function isKairoContentUrl(value, coordinates) {
  try {
    const parsed = new URL(value)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      return false
    }
    if (parsed.href.startsWith(coordinates.rawPrefix)) {
      return true
    }
    const webpage = new URL(coordinates.webUrl)
    return (
      parsed.host === webpage.host &&
      (parsed.pathname === webpage.pathname || parsed.pathname.startsWith(`${webpage.pathname}/`))
    )
  } catch {
    return false
  }
}

function releaseNotesUrl(release, tag, coordinates) {
  const htmlUrl = typeof release.html_url === 'string' ? release.html_url : ''
  if (isKairoContentUrl(htmlUrl, coordinates)) {
    return htmlUrl
  }
  return `${coordinates.webUrl}/releases/tag/${encodeURIComponent(tag)}`
}

export function releaseToChangelogEntry(release, coordinates) {
  if (!release || typeof release !== 'object' || release.draft) {
    return null
  }
  const rawTag = typeof release.tag_name === 'string' ? release.tag_name.trim() : ''
  const tag = rawTag.replace(/^v/i, '')
  if (!VERSION_PATTERN.test(tag)) {
    return null
  }
  const body = typeof release.body === 'string' ? release.body.trim() : ''
  if (!body) {
    return null
  }
  const name = typeof release.name === 'string' ? release.name.trim() : ''
  return {
    version: tag,
    title: (name || tag).slice(0, MAX_TITLE_LENGTH),
    description: body.slice(0, MAX_DESCRIPTION_LENGTH),
    releaseNotesUrl: releaseNotesUrl(release, rawTag || tag, coordinates)
  }
}

export function serializeChangelog(entries) {
  return `${JSON.stringify(entries, null, 2)}\n`
}

async function fetchReleases(coordinates) {
  const headers = {
    accept: 'application/vnd.github+json',
    'user-agent': 'kairo-content-feed-generator'
  }
  if (process.env.GITHUB_TOKEN) {
    headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`
  }
  const response = await fetch(
    `https://api.github.com/repos/${coordinates.owner}/${coordinates.repo}/releases?per_page=100`,
    { headers, signal: AbortSignal.timeout(RELEASES_TIMEOUT_MS) }
  )
  if (!response.ok) {
    throw new Error(`release lookup failed (${response.status})`)
  }
  const json = await response.json()
  if (!Array.isArray(json)) {
    throw new Error('release lookup did not return a list')
  }
  return json
}

export function buildChangelogEntries(releases, coordinates, maxBytes = MAX_OUTPUT_BYTES) {
  const seen = new Set()
  const entries = []
  for (const release of releases) {
    const entry = releaseToChangelogEntry(release, coordinates)
    if (!entry || seen.has(entry.version)) {
      continue
    }
    seen.add(entry.version)
    entries.push(entry)
    // Budget the serialized UTF-8 bytes, so the app never drops the whole feed on its size cap.
    if (Buffer.byteLength(serializeChangelog(entries), 'utf8') > maxBytes) {
      entries.pop()
      break
    }
    if (entries.length >= MAX_ENTRIES) {
      break
    }
  }
  return entries
}

function parseOptions(argv) {
  const options = { input: null, output: DEFAULT_OUTPUT, check: false }
  for (const arg of argv) {
    if (arg === '--check') {
      options.check = true
    } else if (arg.startsWith('--input=')) {
      options.input = arg.slice('--input='.length)
    } else if (arg.startsWith('--output=')) {
      options.output = arg.slice('--output='.length)
    } else {
      throw new Error(`Unknown option ${arg}`)
    }
  }
  return options
}

async function main() {
  const options = parseOptions(process.argv.slice(2))
  const coordinates = repositoryCoordinates()
  const releases = options.input
    ? JSON.parse(readFileSync(options.input, 'utf8'))
    : await fetchReleases(coordinates)
  if (!Array.isArray(releases)) {
    throw new Error('release input must be a list')
  }
  const text = serializeChangelog(buildChangelogEntries(releases, coordinates))
  if (options.check) {
    const current = readFileSync(options.output, 'utf8')
    if (current !== text) {
      throw new Error(`${options.output} is stale; rerun the generator`)
    }
    return
  }
  writeFileSync(options.output, text)
  console.log(`[content-feeds] wrote ${options.output}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`[content-feeds] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  })
}
