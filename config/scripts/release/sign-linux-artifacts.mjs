#!/usr/bin/env node
// Signs every Kairo Linux update artifact with the Ed25519 key in KAIRO_UPDATE_SIGNING_KEY.
// The private half never leaves the Actions secret; only the derived public key is printed.
import { createHash } from 'node:crypto'
import { createReadStream, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { deriveUpdateSigningKey, signUpdateMessage } from './update-signing-key.mjs'

// Version and platform are signed so a feed cannot replay an old artifact under a newer version.
const SIGNATURE_PREFIX = 'kairo-update-v2'
const KEYRING_PATH = path.join(
  import.meta.dirname,
  '../../../src/shared/updater/update-signing-keys.json'
)
const PACKAGE_PATH = path.join(import.meta.dirname, '../../../package.json')

function fail(message) {
  console.error(`[update-signing] ${message}`)
  process.exit(1)
}

function parseOptions(argv) {
  const options = {
    files: [],
    kid: process.env.KAIRO_UPDATE_KID || undefined,
    version: undefined,
    allowUncommittedKey: false
  }
  for (const arg of argv) {
    if (arg === '--allow-uncommitted-key') {
      options.allowUncommittedKey = true
    } else if (arg.startsWith('--kid=')) {
      options.kid = arg.slice('--kid='.length)
    } else if (arg.startsWith('--version=')) {
      options.version = arg.slice('--version='.length)
    } else {
      options.files.push(arg)
    }
  }
  return options
}

/** Match the architecture baked into the artifact name: kairo-linux.AppImage vs kairo-linux-arm64.AppImage. */
function updatePlatformForArtifact(filename) {
  return /(?:^|[._-])(?:arm64|aarch64)(?:[._-]|$)/i.test(filename) ? 'linux-arm64' : 'linux-x64'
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

  const keyring = JSON.parse(readFileSync(KEYRING_PATH, 'utf8'))
  const currentKid = keyring.keys.find((key) => key.status === 'current')?.kid
  const kid = options.kid || currentKid
  if (!kid) {
    fail('no current kid is committed in src/shared/updater/update-signing-keys.json')
  }
  const version = options.version || JSON.parse(readFileSync(PACKAGE_PATH, 'utf8')).version
  if (!version) {
    fail('could not resolve the release version from package.json')
  }

  let keyPair
  try {
    keyPair = deriveUpdateSigningKey(process.env.KAIRO_UPDATE_SIGNING_KEY)
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  }
  console.log(`[update-signing] derived public key (kid ${kid}): ${keyPair.publicKeyBase64}`)

  const committed = keyring.keys.find((key) => key.kid === kid)
  if (committed?.status === 'previous') {
    fail(`kid ${kid} is previous; releases must sign with the current kid ${currentKid}`)
  }
  if (!committed) {
    if (!options.allowUncommittedKey) {
      fail(
        `kid ${kid} is missing from src/shared/updater/update-signing-keys.json; ` +
          `commit publicKey ${keyPair.publicKeyBase64} before a real release`
      )
    }
    console.warn(
      `[update-signing] ${kid} is not committed yet; dry run signs with ${keyPair.publicKeyBase64}`
    )
  } else if (committed.publicKey !== keyPair.publicKeyBase64) {
    if (!options.allowUncommittedKey) {
      fail(
        `KAIRO_UPDATE_SIGNING_KEY does not match committed kid ${kid}; ` +
          `the secret's public key is ${keyPair.publicKeyBase64}`
      )
    }
    console.warn(
      `[update-signing] committed ${kid} does not match the secret; ` +
        `dry run signs with ${keyPair.publicKeyBase64}`
    )
  }

  for (const file of options.files) {
    const artifactPath = path.resolve(file)
    const filename = path.basename(artifactPath)
    const platform = updatePlatformForArtifact(filename)
    const digest = await sha512Hex(artifactPath)
    const message = `${SIGNATURE_PREFIX} ${kid} ${version} ${platform} ${digest} ${filename}`
    const signature = signUpdateMessage(keyPair.privateKey, message)
    const envelope = { kid, signature: Buffer.from(signature).toString('base64') }
    writeFileSync(`${artifactPath}.sig`, `${JSON.stringify(envelope)}\n`)
    console.log(
      `[update-signing] ${filename} version=${version} platform=${platform} sha512=${digest}`
    )
  }
}

await main()
