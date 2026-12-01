#!/usr/bin/env node
// Post-publish proof that the committed key accepts the signatures this release shipped.
// Bundles the same verifier the app installs through, so drift in the gate fails the release.
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { parse } from 'yaml'

const REPOSITORY = process.env.GITHUB_REPOSITORY || 'Studio-Saelix/kairo'
// Any version below the manifest proves the strictly-newer gate without rebuilding the app.
const RUNNING_VERSION = '0.0.0'

function fail(message) {
  console.error(`[verify-release] ${message}`)
  process.exit(1)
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
  return parse(text)
}

async function main() {
  const directory = process.argv[2]
  const tag = process.argv[3]
  if (!directory || !tag) {
    fail('usage: verify-linux-artifacts.mjs <artifact-dir> <tag>')
  }

  const files = await readdir(directory)
  const artifacts = files.filter((name) => /\.(AppImage|deb)$/.test(name))
  if (artifacts.length === 0) {
    fail('the release published no AppImage or deb artifacts')
  }

  const verifier = await loadVerifier()
  const feedUrl = `https://github.com/${REPOSITORY}/releases/download/${tag}`
  try {
    for (const filename of artifacts.sort()) {
      const platform = platformForArtifact(filename)
      const manifest = await readManifest(directory, platform)
      const version = String(manifest?.version ?? '')
      if (!version) {
        fail(`${filename}: the ${platform} manifest has no version`)
      }

      const artifactPath = path.join(directory, filename)
      const entry = Array.isArray(manifest?.files)
        ? manifest.files.find((file) => path.posix.basename(String(file?.url ?? '')) === filename)
        : undefined
      if (entry?.sha512) {
        const actual = createHash('sha512')
          .update(await readFile(artifactPath))
          .digest('base64')
        if (actual !== entry.sha512) {
          fail(`${filename}: manifest sha512 does not match the published bytes`)
        }
      }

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
      console.log(
        `[verify-release] ${filename} version=${version} platform=${platform} kid=${verdict.kid}`
      )
    }
  } finally {
    await rm(verifier.outDir, { recursive: true, force: true })
  }
}

await main()
