#!/usr/bin/env node
// Fails a release before any build or signature when the pushed tag is not v plus package.json's version.
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const PACKAGE_PATH = join(import.meta.dirname, '../../../..', 'package.json')

export function assertReleaseTagMatchesPackage(tag, packageVersion) {
  const normalized = (tag ?? '').trim()
  if (!normalized) {
    throw new Error('release tag is missing')
  }
  if (!/^v\d+\.\d+\.\d+$/.test(normalized)) {
    throw new Error(`release tag must be vX.Y.Z, found ${normalized}`)
  }
  const expected = `v${packageVersion}`
  if (normalized !== expected) {
    throw new Error(
      `release tag ${normalized} does not match package.json version ${packageVersion}; expected ${expected}`
    )
  }
  return expected
}

function main() {
  const tag = process.argv[2] ?? process.env.TAG
  try {
    const { version } = JSON.parse(readFileSync(PACKAGE_PATH, 'utf8'))
    const expected = assertReleaseTagMatchesPackage(tag, version)
    console.log(`[release-tag] ${tag} matches package.json version ${version} (${expected})`)
  } catch (error) {
    console.error(`[release-tag] ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main()
}
