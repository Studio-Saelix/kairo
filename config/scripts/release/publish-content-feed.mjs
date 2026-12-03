#!/usr/bin/env node
// Publishes a verified nudge feed to the content-feed branch with provenance. Refuses stale input,
// an equal issuance with different bytes, and a ref that moved since it was read.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { validateContentFeed, validateSignature } from './validate-content-feed.mjs'

const BRANCH = 'content-feed'
const FEED_DIR = 'src/shared/content-feeds'
const FEED_PATH = `${FEED_DIR}/nudge.json`
const SIGNATURE_PATH = `${FEED_PATH}.sig`
const PROVENANCE_PATH = `${FEED_DIR}/nudge-provenance.json`

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit']
  }).trim()
}

export function publicationFor(feedText, sourceCommit) {
  const feed = JSON.parse(feedText)
  return {
    sourceCommit,
    issuedAt: feed.issuedAt,
    digest: createHash('sha256').update(feedText).digest('hex')
  }
}

/** `publish`, `same`, `stale`, `conflict`, or `invalid`. */
export function comparePublications(current, next) {
  if (!current) {
    return 'publish'
  }
  const currentAt = Date.parse(current.issuedAt)
  const nextAt = Date.parse(next.issuedAt)
  if (!Number.isFinite(currentAt) || !Number.isFinite(nextAt)) {
    return 'invalid'
  }
  if (nextAt < currentAt) {
    return 'stale'
  }
  if (nextAt === currentAt) {
    return current.digest === next.digest ? 'same' : 'conflict'
  }
  return 'publish'
}

function currentPublication(origin) {
  const line = execFileSync('git', ['ls-remote', origin, `refs/heads/${BRANCH}`], {
    encoding: 'utf8'
  }).trim()
  const sha = line.split(/\s+/)[0]
  if (!sha) {
    return null
  }
  const dir = mkdtempSync(join(tmpdir(), 'content-feed-current-'))
  try {
    git(dir, ['init', '--quiet'])
    git(dir, ['remote', 'add', 'origin', origin])
    const ref = `refs/remotes/origin/${BRANCH}`
    git(dir, ['fetch', '--quiet', '--depth=1', 'origin', `+refs/heads/${BRANCH}:${ref}`])
    const feed = git(dir, ['show', `${ref}:${FEED_PATH}`])
    let provenance = null
    try {
      provenance = JSON.parse(git(dir, ['show', `${ref}:${PROVENANCE_PATH}`]))
    } catch {
      provenance = null
    }
    const usable =
      provenance && typeof provenance.issuedAt === 'string' && typeof provenance.digest === 'string'
        ? provenance
        : null
    return { sha, provenance, publication: usable ?? publicationFor(feed, 'unknown') }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function readOptions(argv) {
  const options = {}
  for (let i = 0; i < argv.length; i += 2) {
    options[argv[i].replace(/^--/, '')] = argv[i + 1]
  }
  return options
}

function main(argv) {
  const { feed: feedPath, signature: signaturePath, source } = readOptions(argv)
  const token = process.env.GITHUB_TOKEN
  const repository = process.env.GITHUB_REPOSITORY
  if (!feedPath || !signaturePath || !source || !token || !repository) {
    console.error(
      'usage: publish-content-feed.mjs --feed <file> --signature <file> --source <sha> (GITHUB_TOKEN, GITHUB_REPOSITORY)'
    )
    return 1
  }
  const feedText = readFileSync(feedPath, 'utf8')
  const validFeed = validateContentFeed(feedText)
  const validSignature = validateSignature(readFileSync(signaturePath, 'utf8'))
  const errors = [...validFeed.errors, ...validSignature.errors]
  if (!validFeed.ok || !validSignature.ok) {
    for (const error of errors) {
      console.error(`[content-feed] ${error}`)
    }
    return 1
  }

  const origin = `https://x-access-token:${token}@github.com/${repository}.git`
  const next = publicationFor(feedText, source)
  const current = currentPublication(origin)
  const decision = comparePublications(current?.publication ?? null, next)
  if (decision === 'same') {
    console.log(`[content-feed] ${next.issuedAt} is already published`)
    return 0
  }
  if (decision !== 'publish') {
    console.error(`[content-feed] refusing ${decision} publication of ${next.issuedAt}`)
    return 1
  }

  const dir = mkdtempSync(join(tmpdir(), 'content-feed-publish-'))
  try {
    mkdirSync(join(dir, 'src/shared/content-feeds'), { recursive: true })
    writeFileSync(join(dir, FEED_PATH), feedText)
    writeFileSync(join(dir, SIGNATURE_PATH), readFileSync(signaturePath))
    const provenance = { ...next, publishedAt: new Date().toISOString() }
    writeFileSync(join(dir, PROVENANCE_PATH), `${JSON.stringify(provenance, null, 2)}\n`)
    git(dir, ['init', '--quiet'])
    git(dir, ['checkout', '--quiet', '--orphan', BRANCH])
    git(dir, ['add', FEED_PATH, SIGNATURE_PATH, PROVENANCE_PATH])
    git(dir, [
      '-c',
      'user.name=github-actions[bot]',
      '-c',
      'user.email=41898282+github-actions[bot]@users.noreply.github.com',
      'commit',
      '--quiet',
      '-m',
      `content feed: publish ${next.issuedAt} from ${source}`
    ])
    git(dir, ['remote', 'add', 'origin', origin])
    if (current) {
      git(dir, [
        'push',
        `--force-with-lease=refs/heads/${BRANCH}:${current.sha}`,
        'origin',
        `HEAD:refs/heads/${BRANCH}`
      ])
    } else {
      git(dir, ['push', 'origin', `HEAD:refs/heads/${BRANCH}`])
    }
    console.log(`[content-feed] published ${next.issuedAt} from ${source}`)
    return 0
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2))
}
