#!/usr/bin/env node
// Signs every Kairo Linux update artifact with the Ed25519 key in KAIRO_UPDATE_SIGNING_KEY.
// The private half never leaves the Actions secret; only the derived public key is printed.
import { createHash } from 'node:crypto'
import { createReadStream, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { deriveUpdateSigningKey, signUpdateMessage } from './update-signing-key.mjs'

const SIGNATURE_PREFIX = 'kairo-update-v1'
const DEFAULT_KID = 'kairo-2026-01'
const KEYRING_PATH = path.join(
  import.meta.dirname,
  '../../../src/shared/updater/update-signing-keys.json'
)

function fail(message) {
  console.error(`[update-signing] ${message}`)
  process.exit(1)
}

function parseOptions(argv) {
  const options = {
    files: [],
    kid: process.env.KAIRO_UPDATE_KID || DEFAULT_KID,
    allowUncommittedKey: false
  }
  for (const arg of argv) {
    if (arg === '--allow-uncommitted-key') {
      options.allowUncommittedKey = true
    } else if (arg.startsWith('--kid=')) {
      options.kid = arg.slice('--kid='.length)
    } else {
      options.files.push(arg)
    }
  }
  return options
}

async function sha512Hex(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha512')
    const stream = createReadStream(filePath)
    stream.on('error', reject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

async function main() {
  const options = parseOptions(process.argv.slice(2))
  if (options.files.length === 0) {
    fail('no artifact paths were provided')
  }

  let keyPair
  try {
    keyPair = deriveUpdateSigningKey(process.env.KAIRO_UPDATE_SIGNING_KEY)
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  }
  console.log(
    `[update-signing] derived public key (kid ${options.kid}): ${keyPair.publicKeyBase64}`
  )

  const keyring = JSON.parse(readFileSync(KEYRING_PATH, 'utf8'))
  const committed = keyring.keys.find((key) => key.kid === options.kid)
  if (!committed) {
    if (!options.allowUncommittedKey) {
      fail(
        `kid ${options.kid} is missing from src/shared/updater/update-signing-keys.json; ` +
          `commit publicKey ${keyPair.publicKeyBase64} before a real release`
      )
    }
    console.warn(
      `[update-signing] ${options.kid} is not committed yet; dry run signs with ${keyPair.publicKeyBase64}`
    )
  } else if (committed.publicKey !== keyPair.publicKeyBase64) {
    if (!options.allowUncommittedKey) {
      fail(
        `KAIRO_UPDATE_SIGNING_KEY does not match committed kid ${options.kid}; ` +
          `the secret's public key is ${keyPair.publicKeyBase64}`
      )
    }
    console.warn(
      `[update-signing] committed ${options.kid} does not match the secret; ` +
        `dry run signs with ${keyPair.publicKeyBase64}`
    )
  }

  for (const file of options.files) {
    const artifactPath = path.resolve(file)
    const filename = path.basename(artifactPath)
    const digest = await sha512Hex(artifactPath)
    const message = `${SIGNATURE_PREFIX} ${options.kid} ${digest} ${filename}`
    const signature = signUpdateMessage(keyPair.privateKey, message)
    const envelope = { kid: options.kid, signature: Buffer.from(signature).toString('base64') }
    writeFileSync(`${artifactPath}.sig`, `${JSON.stringify(envelope)}\n`)
    console.log(`[update-signing] ${filename} sha512=${digest}`)
  }
}

await main()
