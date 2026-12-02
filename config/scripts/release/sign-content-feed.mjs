#!/usr/bin/env node
// Signs a content feed with the same Ed25519 key that signs Kairo update artifacts.
// The private seed is read from KAIRO_UPDATE_SIGNING_KEY; only the derived public key is printed.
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
const KEYRING_PATH = path.join(
  import.meta.dirname,
  '../../../src/shared/updater/update-signing-keys.json'
)

function fail(message) {
  console.error(`[content-feed-signing] ${message}`)
  process.exit(1)
}

function parseOptions(argv) {
  const options = {
    file: null,
    kind: 'nudge',
    kid: process.env.KAIRO_UPDATE_KID || undefined,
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
    fail('no current kid is committed in src/shared/updater/update-signing-keys.json')
  }

  let keyPair
  try {
    keyPair = deriveUpdateSigningKey(process.env.KAIRO_UPDATE_SIGNING_KEY)
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  }
  const committed = keyring.keys.find((key) => key.kid === kid)
  if (committed && committed.publicKey !== keyPair.publicKeyBase64) {
    fail(`KAIRO_UPDATE_SIGNING_KEY does not match committed kid ${kid}`)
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
