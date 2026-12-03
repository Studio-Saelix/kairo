#!/usr/bin/env node
// Post-build proof that the committed key accepts the signatures this release shipped, plus the
// manifests, hashes and SHA256SUMS that identify the exact asset bytes. Bundles the same verifier
// the app installs through, so drift in the gate fails the release. With a record path it writes the
// identity the publisher must match again before publishing.
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { verifyReleaseAssets } from './publication/release-asset-identity.mjs'

const REPOSITORY = process.env.GITHUB_REPOSITORY || 'Studio-Saelix/kairo'
// Any version below the manifest proves the strictly-newer gate without rebuilding the app.
const RUNNING_VERSION = '0.0.0'

function fail(message) {
  throw new Error(message)
}

export function platformForArtifact(filename) {
  return /(?:^|[._-])(?:arm64|aarch64)(?:[._-]|$)/i.test(filename) ? 'linux-arm64' : 'linux-x64'
}

async function loadVerifier() {
  const outDir = await mkdtemp(path.join(os.tmpdir(), 'kairo-verify-release-'))
  const outfile = path.join(outDir, 'update-signature.cjs')
  await build({
    entryPoints: [path.resolve('src/main/updater/signed-update/update-signature.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    outfile,
    logLevel: 'silent'
  })
  // CommonJS so tweetnacl's UMD `require('crypto')` resolves instead of becoming a dynamic ESM require.
  const module = createRequire(import.meta.url)(outfile)
  return { module, outDir }
}

async function readManifest(directory, platform) {
  const name = platform === 'linux-arm64' ? 'latest-linux-arm64.yml' : 'latest-linux.yml'
  const manifestPath = path.join(directory, name)
  let text
  try {
    text = await readFile(manifestPath, 'utf8')
  } catch {
    fail(`missing release manifest ${name}`)
  }
  const { parse } = await import('yaml')
  return parse(text)
}

export async function verifyLinuxSignatures({
  directory,
  tag,
  repository = REPOSITORY,
  log = console.log
}) {
  const files = await readdir(directory)
  const artifacts = files.filter((name) => /\.(AppImage|deb)$/.test(name))
  if (artifacts.length === 0) {
    fail('the release published no AppImage or deb artifacts')
  }

  const verifier = await loadVerifier()
  const feedUrl = `https://github.com/${repository}/releases/download/${tag}`
  try {
    for (const filename of artifacts.sort()) {
      const platform = platformForArtifact(filename)
      const manifest = await readManifest(directory, platform)
      const version = String(manifest?.version ?? '')
      if (!version) {
        fail(`${filename}: the ${platform} manifest has no version`)
      }

      const artifactPath = path.join(directory, filename)
      let signatureText
      try {
        signatureText = await readFile(`${artifactPath}.sig`, 'utf8')
      } catch {
        fail(`${filename}: published .sig is missing`)
      }

      const verdict = await verifier.module.verifyKairoUpdateSignature({
        artifactPath,
        artifactFilename: filename,
        feedUrl,
        targetVersion: version,
        runningVersion: RUNNING_VERSION,
        platform,
        fetchSignature: async () => signatureText
      })
      if (!verdict.ok) {
        fail(`${filename}: ${verdict.reason}${verdict.detail ? ` (${verdict.detail})` : ''}`)
      }
      log(`[verify-release] ${filename} version=${version} platform=${platform} kid=${verdict.kid}`)
    }
  } finally {
    await rm(verifier.outDir, { recursive: true, force: true })
  }
}

function releaseMetadata(tag, repository) {
  return JSON.parse(
    execFileSync(
      'gh',
      [
        'api',
        `repos/${repository}/releases/tags/${tag}`,
        '--jq',
        '{id, tag_name, draft, assets: [.assets[] | {id, name, size, state, updated_at, digest}]}'
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    )
  )
}

export async function recordVerifiedRelease({
  directory,
  tag,
  releaseSha,
  repository = REPOSITORY,
  log = console.log
}) {
  if (!releaseSha) {
    fail('RELEASE_SHA is required to record a verified release')
  }
  const identity = await verifyReleaseAssets({ directory, tag })
  await verifyLinuxSignatures({ directory, tag, repository, log })
  const release = releaseMetadata(tag, repository)
  if (release.tag_name !== tag) {
    fail(`release metadata names ${release.tag_name}, expected ${tag}`)
  }
  return {
    schemaVersion: 1,
    tag,
    releaseSha,
    releaseId: release.id,
    draft: release.draft,
    releaseAssets: release.assets,
    manifests: identity.manifests,
    assets: identity.assets
  }
}

async function main() {
  const directory = process.argv[2]
  const tag = process.argv[3]
  if (!directory || !tag) {
    fail('usage: verify-linux-artifacts.mjs <artifact-dir> <tag>')
  }
  const recordPath = process.env.VERIFICATION_RECORD
  if (recordPath) {
    const record = await recordVerifiedRelease({
      directory,
      tag,
      releaseSha: process.env.RELEASE_SHA
    })
    await writeFile(recordPath, `${JSON.stringify(record, null, 2)}\n`)
    console.log(`[verify-release] wrote ${recordPath}`)
    return
  }
  await verifyReleaseAssets({ directory, tag })
  await verifyLinuxSignatures({ directory, tag })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`[verify-release] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  })
}
