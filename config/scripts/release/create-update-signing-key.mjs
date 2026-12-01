#!/usr/bin/env node
// One-time owner helper: writes a fresh Ed25519 seed to a file and prints only its public key.
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { deriveUpdateSigningKey } from './update-signing-key.mjs'

const outputPath = process.argv[2] ?? 'kairo-update-seed.b64'
const seed = randomBytes(32).toString('base64')
writeFileSync(outputPath, `${seed}\n`, { mode: 0o600 })
console.log(`seed written to ${outputPath}`)
console.log(`public key: ${deriveUpdateSigningKey(seed).publicKeyBase64}`)
