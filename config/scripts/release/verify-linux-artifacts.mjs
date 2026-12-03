#!/usr/bin/env node
// Post-build proof that the committed key accepts the signatures this release shipped, plus the
// manifests, hashes and SHA256SUMS that identify the exact asset bytes. Bundles the same verifier
// the app installs through. Runs in the serialized publish job immediately before publication.
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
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

async function main() {
  const directory = process.argv[2]
  const tag = process.argv[3]
  if (!directory || !tag) {
    fail('usage: verify-linux-artifacts.mjs <artifact-dir> <tag>')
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
