#!/usr/bin/env node
// Signs a content feed with the same Ed25519 key that signs Kairo update artifacts.
// The private seed is read from KAIRO_UPDATE_SIGNING_KEY; only the derived public key is printed.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { deriveUpdateSigningKey, signUpdateMessage } from './update-signing-key.mjs'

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
  const options = { file: null, kind: 'nudge', kid: process.env.KAIRO_UPDATE_KID || undefined }
  for (const arg of argv) {
    if (arg.startsWith('--kind=')) {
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

function main() {
  const options = parseOptions(process.argv.slice(2))
  if (!options.file) {
    fail('usage: sign-content-feed.mjs [--kind=nudge] <feed.json>')
  }
  if (options.kind !== 'nudge') {
    fail(`unsupported feed kind ${options.kind}`)
  }

  const keyring = JSON.parse(readFileSync(KEYRING_PATH, 'utf8'))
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
