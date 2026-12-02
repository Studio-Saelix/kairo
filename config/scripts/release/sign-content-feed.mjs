#!/usr/bin/env node
// Signs a content feed with a dedicated content-feed Ed25519 key. Never reuse the update signing
// seed: that seed signs installable release artifacts. The private seed is read from
// KAIRO_CONTENT_FEED_SIGNING_KEY; only the derived public key is printed.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import {
  deriveUpdateSigningKey,
  signUpdateMessage,
  verifyUpdateMessage
} from './update-signing-key.mjs'

const SIGNATURE_PREFIX = 'kairo-content-feed-v1'
const SIGNING_KEY_ENV = 'KAIRO_CONTENT_FEED_SIGNING_KEY'
const KID_ENV = 'KAIRO_CONTENT_FEED_KID'
const KEYRING_PATH = path.join(
  import.meta.dirname,
  '../../../src/shared/content-feeds/content-feed-signing-keys.json'
)

function fail(message) {
  console.error(`[content-feed-signing] ${message}`)
  process.exit(1)
}

function parseOptions(argv) {
  const options = {
    file: null,
    kind: 'nudge',
    kid: process.env[KID_ENV] || undefined,
    verifyOnly: false
  }
  for (const arg of argv) {
    if (arg === '--verify') {
      options.verifyOnly = true
    } else if (arg.startsWith('--kind=')) {
      options.kind = arg.slice('--kind='.length)
    } else if (arg.startsWith('--kid=')) {
      options.kid = arg.slice('--kid='.length)
    } else {
      options.file = arg
    }
  }
  return options
}

function canonicalMessage(kind, bytes) {
  return `${SIGNATURE_PREFIX} ${kind} ${createHash('sha512').update(bytes).digest('hex')}`
}

/** Checks a detached signature against the committed keyring without the private seed. */
function verifySignature(file, kind, keyring) {
  let envelope
  try {
    envelope = JSON.parse(readFileSync(`${file}.sig`, 'utf8'))
  } catch {
    fail(`signature envelope is missing or unreadable at ${file}.sig`)
  }
  if (!envelope || typeof envelope.kid !== 'string' || typeof envelope.signature !== 'string') {
    fail('signature envelope must contain a kid and a base64 signature')
  }
  const committed = keyring.keys.find((key) => key.kid === envelope.kid)
  if (!committed) {
    fail(`signature kid ${envelope.kid} is not committed in the keyring`)
  }
  const signature = Buffer.from(envelope.signature, 'base64')
  if (signature.length !== 64) {
    fail('signature must be 64 bytes')
  }
  const bytes = readFileSync(file)
  if (!verifyUpdateMessage(committed.publicKey, canonicalMessage(kind, bytes), signature)) {
    fail(`signature does not verify against committed kid ${envelope.kid}`)
  }
  console.log(`[content-feed-signing] verified ${file} with ${envelope.kid}`)
}

function main() {
  const options = parseOptions(process.argv.slice(2))
  if (!options.file) {
    fail('usage: sign-content-feed.mjs [--kind=nudge] [--verify] <feed.json>')
  }
  if (options.kind !== 'nudge') {
    fail(`unsupported feed kind ${options.kind}`)
  }

  const keyring = JSON.parse(readFileSync(KEYRING_PATH, 'utf8'))
  if (options.verifyOnly) {
    verifySignature(options.file, options.kind, keyring)
    return
  }

  const kid = options.kid || keyring.keys.find((key) => key.status === 'current')?.kid
  if (!kid) {
    fail(
      'no current content-feed kid is committed in src/shared/content-feeds/content-feed-signing-keys.json; create a dedicated content-feed key first'
    )
  }

  let keyPair
  try {
    keyPair = deriveUpdateSigningKey(process.env[SIGNING_KEY_ENV])
  } catch (error) {
    fail(
      `${error instanceof Error ? error.message : String(error)}; set ${SIGNING_KEY_ENV} to a dedicated content-feed seed, never the update signing key`
    )
  }
  const committed = keyring.keys.find((key) => key.kid === kid)
  if (committed && committed.publicKey !== keyPair.publicKeyBase64) {
    fail(`${SIGNING_KEY_ENV} does not match committed content-feed kid ${kid}`)
  }

  const bytes = readFileSync(options.file)
  const signature = signUpdateMessage(keyPair.privateKey, canonicalMessage(options.kind, bytes))
  const envelope = `${JSON.stringify({
    kid,
    signature: Buffer.from(signature).toString('base64')
  })}\n`
  writeFileSync(`${options.file}.sig`, envelope)
  console.log(`[content-feed-signing] signed ${options.file} with ${kid}`)
  console.log(`[content-feed-signing] public key ${keyPair.publicKeyBase64}`)
}

main()
