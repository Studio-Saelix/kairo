#!/usr/bin/env node
// Validates the tracked nudge feed against the app's contract using Node built-ins only, so the
// secret-bearing signing job never installs dependencies. Also checks the detached signature size.
import { readFileSync } from 'node:fs'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

export const MAX_FEED_BYTES = 256 * 1024
export const MAX_SIGNATURE_BYTES = 4 * 1024
export const MAX_FUTURE_SKEW_MS = 5 * 60_000

const TOP_LEVEL = new Set(['id', 'minVersion', 'maxVersion', 'issuedAt', 'expiresAt', 'rollout'])
const ROLLOUT_KEYS = new Set(['version', 'flags'])
const FLAG_KEYS = new Set(['state', 'percent', 'minVersion', 'maxVersion'])
const STATES = new Set(['default', 'off', 'on'])
const VERSION = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isVersion(value) {
  return typeof value === 'string' && VERSION.test(value.trim())
}

function core(value) {
  const [major = '0', minor = '0', patch = '0'] = value.trim().replace(/^v/i, '').split(/[.+-]/)
  return [Number(major), Number(minor), Number(patch)]
}

function compareVersions(left, right) {
  const a = core(left)
  const b = core(right)
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) {
      return a[i] < b[i] ? -1 : 1
    }
  }
  // A prerelease sorts below its release; otherwise compare the suffix text.
  const aPre = left.includes('-')
  const bPre = right.includes('-')
  if (aPre !== bPre) {
    return aPre ? -1 : 1
  }
  return left.localeCompare(right)
}

function validateRollout(rollout, errors) {
  if (!isRecord(rollout)) {
    errors.push('rollout must be an object')
    return
  }
  for (const key of Object.keys(rollout)) {
    if (!ROLLOUT_KEYS.has(key)) {
      errors.push(`rollout has an unknown key: ${key}`)
    }
  }
  if (rollout.version !== 1) {
    errors.push('rollout.version must be 1')
  }
  if (!isRecord(rollout.flags)) {
    errors.push('rollout.flags must be an object')
    return
  }
  for (const [name, entry] of Object.entries(rollout.flags)) {
    if (!isRecord(entry)) {
      errors.push(`rollout.flags.${name} must be an object`)
      continue
    }
    for (const key of Object.keys(entry)) {
      if (!FLAG_KEYS.has(key)) {
        errors.push(`rollout.flags.${name} has an unknown key: ${key}`)
      }
    }
    if (!STATES.has(entry.state)) {
      errors.push(`rollout.flags.${name}.state is invalid`)
    }
    if (
      entry.percent !== undefined &&
      (typeof entry.percent !== 'number' || entry.percent < 0 || entry.percent > 100)
    ) {
      errors.push(`rollout.flags.${name}.percent must be between 0 and 100`)
    }
    for (const bound of ['minVersion', 'maxVersion']) {
      if (entry[bound] !== undefined && !isVersion(entry[bound])) {
        errors.push(`rollout.flags.${name}.${bound} is not a version`)
      }
    }
    if (
      isVersion(entry.minVersion) &&
      isVersion(entry.maxVersion) &&
      compareVersions(entry.minVersion, entry.maxVersion) > 0
    ) {
      errors.push(`rollout.flags.${name} has minVersion above maxVersion`)
    }
  }
}

/** Returns every contract error for a feed text at an explicit time. */
export function validateContentFeed(text, now = Date.now()) {
  const errors = []
  if (Buffer.byteLength(text, 'utf8') > MAX_FEED_BYTES) {
    errors.push(`feed exceeds ${MAX_FEED_BYTES} bytes`)
  }
  let feed
  try {
    feed = JSON.parse(text)
  } catch {
    return { ok: false, errors: [...errors, 'feed is not JSON'] }
  }
  if (!isRecord(feed)) {
    return { ok: false, errors: [...errors, 'feed must be an object'] }
  }
  for (const key of Object.keys(feed)) {
    if (!TOP_LEVEL.has(key)) {
      errors.push(`feed has an unknown key: ${key}`)
    }
  }
  const issued = typeof feed.issuedAt === 'string' ? Date.parse(feed.issuedAt) : Number.NaN
  const expires = typeof feed.expiresAt === 'string' ? Date.parse(feed.expiresAt) : Number.NaN
  if (!Number.isFinite(issued)) {
    errors.push('issuedAt must be an ISO timestamp')
  }
  if (!Number.isFinite(expires)) {
    errors.push('expiresAt must be an ISO timestamp')
  }
  if (Number.isFinite(issued) && Number.isFinite(expires) && issued >= expires) {
    errors.push('issuedAt must be before expiresAt')
  }
  if (Number.isFinite(expires) && expires <= now) {
    errors.push('the feed is expired')
  }
  if (Number.isFinite(issued) && issued > now + MAX_FUTURE_SKEW_MS) {
    errors.push('issuedAt is too far in the future')
  }
  if (
    feed.id !== undefined &&
    (typeof feed.id !== 'string' || !feed.id.trim() || feed.id.length > 128)
  ) {
    errors.push('id must be a non-empty string of at most 128 characters')
  }
  for (const bound of ['minVersion', 'maxVersion']) {
    if (feed[bound] !== undefined && !isVersion(feed[bound])) {
      errors.push(`${bound} is not a version`)
    }
  }
  const hasRange = feed.minVersion !== undefined || feed.maxVersion !== undefined
  if (hasRange !== (feed.id !== undefined)) {
    errors.push('a nudge id and version range travel together')
  }
  if (
    isVersion(feed.minVersion) &&
    isVersion(feed.maxVersion) &&
    compareVersions(feed.minVersion, feed.maxVersion) > 0
  ) {
    errors.push('minVersion is above maxVersion')
  }
  if (feed.id === undefined && feed.rollout === undefined) {
    errors.push('the feed changes nothing')
  }
  if (feed.rollout !== undefined) {
    validateRollout(feed.rollout, errors)
  }
  return { ok: errors.length === 0, errors }
}

export function validateSignature(text) {
  const errors = []
  if (Buffer.byteLength(text, 'utf8') > MAX_SIGNATURE_BYTES) {
    errors.push(`signature exceeds ${MAX_SIGNATURE_BYTES} bytes`)
  }
  let envelope
  try {
    envelope = JSON.parse(text)
  } catch {
    return { ok: false, errors: [...errors, 'signature is not JSON'] }
  }
  if (!isRecord(envelope) || typeof envelope.kid !== 'string' || !envelope.kid) {
    errors.push('signature needs a kid')
  }
  if (!isRecord(envelope) || typeof envelope.signature !== 'string') {
    errors.push('signature needs a signature string')
  } else if (Buffer.from(envelope.signature, 'base64').length !== 64) {
    errors.push('signature must be 64 bytes')
  }
  return { ok: errors.length === 0, errors }
}

function main(argv) {
  const paths = argv.filter((arg) => !arg.startsWith('--'))
  if (paths.length < 1 || paths.length > 2) {
    console.error('usage: validate-content-feed.mjs <feed.json> [signature.json]')
    return 1
  }
  const feed = validateContentFeed(readFileSync(paths[0], 'utf8'))
  const signature = paths[1] ? validateSignature(readFileSync(paths[1], 'utf8')) : null
  const errors = [...feed.errors, ...(signature?.errors ?? [])]
  if (!feed.ok || (signature && !signature.ok)) {
    for (const error of errors) {
      console.error(`[content-feed] ${error}`)
    }
    return 1
  }
  console.log(`[content-feed] ${paths[0]} matches the app contract`)
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2))
}
