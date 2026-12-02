import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import nacl from 'tweetnacl'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  canonicalUpdateSignatureMessage,
  encodeUpdateSignatureEnvelope,
  getUpdateSignatureUrl,
  sha512Hex,
  verifyKairoUpdateSignature
} from './update-signature'

const KID = 'kairo-test-key'
const ARTIFACT_NAME = 'kairo-linux.AppImage'
const PLATFORM = 'linux-x64'
const FEED_URL = 'https://github.com/Studio-Saelix/kairo/releases/download/v1.4.215'

type Fixture = { publicKeyBase64: string; envelope: string; sha512Hex: string }

function signArtifact(input: {
  kid: string
  version: string
  platform: string
  sha512Hex: string
  filename: string
  publicKey?: Uint8Array
  secretKey?: Uint8Array
}): { publicKeyBase64: string; envelope: string } {
  const pair =
    input.publicKey && input.secretKey
      ? { publicKey: input.publicKey, secretKey: input.secretKey }
      : nacl.sign.keyPair()
  const message = canonicalUpdateSignatureMessage(input)
  const signature = nacl.sign.detached(new TextEncoder().encode(message), pair.secretKey)
  return {
    publicKeyBase64: Buffer.from(pair.publicKey).toString('base64'),
    envelope: encodeUpdateSignatureEnvelope(input.kid, signature)
  }
}

function verifierInput(overrides: {
  artifactPath: string
  artifactFilename?: string
  envelope?: string | null
  publicKeyBase64?: string
  kid?: string
  targetVersion?: string
  runningVersion?: string
  platform?: string
  allowDowngrade?: boolean
  feedUrl?: string | null
}) {
  const { envelope = null, publicKeyBase64 = '', kid = KID } = overrides
  return {
    artifactPath: overrides.artifactPath,
    artifactFilename: overrides.artifactFilename ?? path.basename(overrides.artifactPath),
    feedUrl: overrides.feedUrl === undefined ? FEED_URL : overrides.feedUrl,
    targetVersion: overrides.targetVersion ?? '1.4.215',
    runningVersion: overrides.runningVersion ?? '1.4.214',
    platform: overrides.platform ?? PLATFORM,
    allowDowngrade: overrides.allowDowngrade,
    keys: [{ kid, publicKeyBase64 }],
    fetchSignature: async () => envelope
  }
}

describe('Kairo update signature', () => {
  let workDir: string

  beforeAll(async () => {
    workDir = await mkdtemp(path.join(tmpdir(), 'kairo-update-signature-'))
  })

  afterAll(async () => {
    await rm(workDir, { recursive: true, force: true })
  })

  async function artifact(name: string, bytes: string): Promise<{ filePath: string }> {
    const filePath = path.join(workDir, name)
    await writeFile(filePath, bytes)
    return { filePath }
  }

  function fixtureFor(
    sha512Hex: string,
    filename = ARTIFACT_NAME,
    version = '1.4.215',
    platform = PLATFORM
  ): Fixture {
    const signed = signArtifact({ kid: KID, version, platform, sha512Hex, filename })
    return { ...signed, sha512Hex }
  }

  it('accepts a genuine newer artifact signed by a trusted key', async () => {
    const bytes = 'trusted update bytes'
    const artifactFile = await artifact('trusted.AppImage', bytes)
    const fixture = fixtureFor(sha512Hex(Buffer.from(bytes)), path.basename(artifactFile.filePath))

    const verdict = await verifyKairoUpdateSignature(
      verifierInput({
        artifactPath: artifactFile.filePath,
        envelope: fixture.envelope,
        publicKeyBase64: fixture.publicKeyBase64
      })
    )

    expect(verdict).toEqual({ ok: true, kid: KID })
  })

  it('rejects an old signed artifact served under a 9.9.9 manifest', async () => {
    const bytes = 'genuinely signed in 2024'
    const artifactFile = await artifact('rollback.AppImage', bytes)
    const oldRelease = fixtureFor(
      sha512Hex(Buffer.from(bytes)),
      path.basename(artifactFile.filePath),
      '1.4.100'
    )

    const verdict = await verifyKairoUpdateSignature(
      verifierInput({
        artifactPath: artifactFile.filePath,
        envelope: oldRelease.envelope,
        publicKeyBase64: oldRelease.publicKeyBase64,
        targetVersion: '9.9.9',
        runningVersion: '1.4.214'
      })
    )

    expect(verdict).toMatchObject({ ok: false, reason: 'signature-mismatch' })
  })

  it('rejects a manifest version that differs from the signed version', async () => {
    const bytes = 'version-bound bytes'
    const artifactFile = await artifact('version-mismatch.AppImage', bytes)
    const signedFor = fixtureFor(
      sha512Hex(Buffer.from(bytes)),
      path.basename(artifactFile.filePath),
      '1.4.215'
    )

    const verdict = await verifyKairoUpdateSignature(
      verifierInput({
        artifactPath: artifactFile.filePath,
        envelope: signedFor.envelope,
        publicKeyBase64: signedFor.publicKeyBase64,
        targetVersion: '1.4.216',
        runningVersion: '1.4.214'
      })
    )

    expect(verdict).toMatchObject({ ok: false, reason: 'signature-mismatch' })
  })

  it('rejects the legacy v1 canonical line instead of accepting it leniently', async () => {
    const bytes = 'legacy bytes'
    const artifactFile = await artifact('legacy.AppImage', bytes)
    const pair = nacl.sign.keyPair()
    const filename = path.basename(artifactFile.filePath)
    const v1Message = `kairo-update-v1 ${KID} ${sha512Hex(Buffer.from(bytes))} ${filename}`
    const signature = nacl.sign.detached(new TextEncoder().encode(v1Message), pair.secretKey)

    const verdict = await verifyKairoUpdateSignature(
      verifierInput({
        artifactPath: artifactFile.filePath,
        envelope: encodeUpdateSignatureEnvelope(KID, signature),
        publicKeyBase64: Buffer.from(pair.publicKey).toString('base64')
      })
    )

    expect(verdict).toMatchObject({ ok: false, reason: 'signature-mismatch' })
  })

  it('rejects a signature bound to a different platform', async () => {
    const bytes = 'arm bytes'
    const artifactFile = await artifact('arm.AppImage', bytes)
    const armRelease = fixtureFor(
      sha512Hex(Buffer.from(bytes)),
      path.basename(artifactFile.filePath),
      '1.4.215',
      'linux-arm64'
    )

    const verdict = await verifyKairoUpdateSignature(
      verifierInput({
        artifactPath: artifactFile.filePath,
        envelope: armRelease.envelope,
        publicKeyBase64: armRelease.publicKeyBase64,
        platform: PLATFORM
      })
    )

    expect(verdict).toMatchObject({ ok: false, reason: 'signature-mismatch' })
  })

  it('rejects a tampered artifact', async () => {
    const artifactFile = await artifact('tampered.AppImage', 'original bytes')
    const fixture = fixtureFor(
      sha512Hex(Buffer.from('original bytes')),
      path.basename(artifactFile.filePath)
    )
    await writeFile(artifactFile.filePath, 'tampered bytes')

    const verdict = await verifyKairoUpdateSignature(
      verifierInput({
        artifactPath: artifactFile.filePath,
        envelope: fixture.envelope,
        publicKeyBase64: fixture.publicKeyBase64
      })
    )

    expect(verdict).toMatchObject({ ok: false, reason: 'signature-mismatch' })
  })

  it('rejects a missing signature', async () => {
    const artifactFile = await artifact('missing.AppImage', 'bytes')
    const verdict = await verifyKairoUpdateSignature(
      verifierInput({ artifactPath: artifactFile.filePath, envelope: null })
    )
    expect(verdict).toMatchObject({ ok: false, reason: 'missing-signature' })
  })

  it('rejects an unknown kid', async () => {
    const bytes = 'bytes'
    const artifactFile = await artifact('unknown-kid.AppImage', bytes)
    const fixture = fixtureFor(sha512Hex(Buffer.from(bytes)), path.basename(artifactFile.filePath))

    const verdict = await verifyKairoUpdateSignature(
      verifierInput({
        artifactPath: artifactFile.filePath,
        envelope: fixture.envelope,
        publicKeyBase64: fixture.publicKeyBase64,
        kid: 'rotated-away'
      })
    )

    expect(verdict).toMatchObject({ ok: false, reason: 'unknown-signing-key' })
  })

  it('rejects a signature made by a different key', async () => {
    const bytes = 'bytes'
    const artifactFile = await artifact('wrong-key.AppImage', bytes)
    const trusted = signArtifact({
      kid: KID,
      version: '1.4.215',
      platform: PLATFORM,
      sha512Hex: sha512Hex(Buffer.from(bytes)),
      filename: path.basename(artifactFile.filePath)
    })
    const attacker = nacl.sign.keyPair()
    const forgedEnvelope = signArtifact({
      kid: KID,
      version: '1.4.215',
      platform: PLATFORM,
      sha512Hex: sha512Hex(Buffer.from(bytes)),
      filename: path.basename(artifactFile.filePath),
      publicKey: attacker.publicKey,
      secretKey: attacker.secretKey
    })

    const verdict = await verifyKairoUpdateSignature(
      verifierInput({
        artifactPath: artifactFile.filePath,
        envelope: forgedEnvelope.envelope,
        publicKeyBase64: trusted.publicKeyBase64
      })
    )

    expect(verdict).toMatchObject({ ok: false, reason: 'signature-mismatch' })
  })

  it('rejects a downgrade without reading the artifact', async () => {
    const verdict = await verifyKairoUpdateSignature({
      artifactPath: path.join(workDir, 'absent.AppImage'),
      artifactFilename: ARTIFACT_NAME,
      feedUrl: FEED_URL,
      targetVersion: '1.4.214',
      runningVersion: '1.4.214',
      platform: PLATFORM,
      fetchSignature: async () => {
        throw new Error('must not fetch a downgrade')
      }
    })
    expect(verdict).toMatchObject({ ok: false, reason: 'version-not-newer' })
  })

  it('allows an explicit pinned downgrade', async () => {
    const bytes = 'pinned bytes'
    const artifactFile = await artifact('pinned.AppImage', bytes)
    const fixture = fixtureFor(
      sha512Hex(Buffer.from(bytes)),
      path.basename(artifactFile.filePath),
      '1.4.100'
    )

    const verdict = await verifyKairoUpdateSignature({
      ...verifierInput({
        artifactPath: artifactFile.filePath,
        envelope: fixture.envelope,
        publicKeyBase64: fixture.publicKeyBase64,
        targetVersion: '1.4.100',
        runningVersion: '1.4.214',
        allowDowngrade: true
      })
    })
    expect(verdict).toEqual({ ok: true, kid: KID })
  })

  it('rejects a feed outside the Kairo releases', async () => {
    const artifactFile = await artifact('upstream.AppImage', 'bytes')
    const verdict = await verifyKairoUpdateSignature({
      ...verifierInput({
        artifactPath: artifactFile.filePath,
        envelope: '{}',
        feedUrl: 'https://github.com/stablyai/orca/releases/download/v1.4.215'
      })
    })
    expect(verdict).toMatchObject({ ok: false, reason: 'untrusted-feed' })
  })

  it('rejects a malformed signature envelope', async () => {
    const artifactFile = await artifact('malformed.AppImage', 'bytes')
    const verdict = await verifyKairoUpdateSignature({
      ...verifierInput({ artifactPath: artifactFile.filePath, envelope: 'not-json' })
    })
    expect(verdict).toMatchObject({ ok: false, reason: 'malformed-signature' })
  })

  it('builds the version-bound canonical line and signature URLs for stable and dev feeds', () => {
    expect(
      canonicalUpdateSignatureMessage({
        kid: 'k',
        version: '1.4.215',
        platform: 'linux-x64',
        sha512Hex: 'a'.repeat(128),
        filename: 'f.AppImage'
      })
    ).toBe(`kairo-update-v2 k 1.4.215 linux-x64 ${'a'.repeat(128)} f.AppImage`)

    expect(getUpdateSignatureUrl(FEED_URL, 'kairo-linux.AppImage')).toBe(
      `${FEED_URL}/kairo-linux.AppImage.sig`
    )
    expect(
      getUpdateSignatureUrl(
        'https://github.com/Studio-Saelix/kairo-hourly/releases/download/v1.4.214-hourly.202612011200',
        'kairo-linux.AppImage'
      )
    ).toBe(
      'https://github.com/Studio-Saelix/kairo-hourly/releases/download/v1.4.214-hourly.202612011200/kairo-linux.AppImage.sig'
    )
    expect(
      getUpdateSignatureUrl(
        'https://github.com/stablyai/orca/releases/download/v1.4.215',
        'x.AppImage'
      )
    ).toBeNull()
  })
})
