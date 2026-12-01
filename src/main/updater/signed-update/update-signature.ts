import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import nacl from 'tweetnacl'
import { isKairoReleaseDownloadUrl } from '../../../shared/releases/kairo-release-feed-guard'
import {
  updaterCodedMessage,
  type UpdaterCodedMessage
} from '../../../shared/updater/updater-failure-copy'
import {
  KAIRO_UPDATE_SIGNING_KEYS,
  type KairoUpdateSigningKey
} from '../../../shared/updater/update-signature-keyring'
import { compareVersions } from '../releases/updater-fallback'

export const KAIRO_UPDATE_SIGNATURE_PREFIX = 'kairo-update-v2'

const ED25519_SIGNATURE_BYTES = 64
const ED25519_PUBLIC_KEY_BYTES = 32

export type UpdateSignatureFailureReason =
  | 'missing-signature'
  | 'malformed-signature'
  | 'unknown-signing-key'
  | 'signature-mismatch'
  | 'artifact-unreadable'
  | 'version-not-newer'
  | 'untrusted-feed'

export type UpdateSignatureVerdict =
  | { ok: true; kid: string }
  | {
      ok: false
      reason: UpdateSignatureFailureReason
      coded: UpdaterCodedMessage
      detail?: string
    }

/** The exact bytes a release signs, one line per artifact. */
export function canonicalUpdateSignatureMessage(input: {
  kid: string
  /** Manifest version; must match the running app's strictly-newer expectation. */
  version: string
  /** Artifact platform token such as `linux-x64` or `linux-arm64`. */
  platform: string
  sha512Hex: string
  filename: string
}): string {
  // Every release reuses the same filename, so version and platform must be inside the signature
  // or a feed attacker could replay an older signed artifact as a newer release.
  return `${KAIRO_UPDATE_SIGNATURE_PREFIX} ${input.kid} ${input.version} ${input.platform} ${input.sha512Hex} ${input.filename}`
}

/** Platform token for the running artifact; Linux releases only ship x64 and arm64. */
export function resolveUpdatePlatform(
  platform: string = process.platform,
  arch: string = process.arch
): string {
  return `${platform}-${arch === 'arm64' ? 'arm64' : 'x64'}`
}

export function sha512Hex(data: Uint8Array): string {
  return createHash('sha512').update(data).digest('hex')
}

export function sha512HexOfFile(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha512')
    const stream = createReadStream(filePath)
    stream.on('error', reject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

export type UpdateSignatureEnvelope = {
  kid: string
  signature: Uint8Array
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** `<artifact>.sig` is a single JSON envelope so the app learns the kid before verifying. */
export function parseUpdateSignatureEnvelope(text: string): UpdateSignatureEnvelope | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(value)) {
    return null
  }
  const { kid, signature } = value
  if (typeof kid !== 'string' || !kid.trim() || typeof signature !== 'string') {
    return null
  }
  const bytes = Buffer.from(signature, 'base64')
  if (bytes.length !== ED25519_SIGNATURE_BYTES) {
    return null
  }
  return { kid: kid.trim(), signature: new Uint8Array(bytes) }
}

export function encodeUpdateSignatureEnvelope(kid: string, signature: Uint8Array): string {
  return `${JSON.stringify({ kid, signature: Buffer.from(signature).toString('base64') })}\n`
}

export function decodeUpdatePublicKey(key: KairoUpdateSigningKey): Uint8Array | null {
  const bytes = Buffer.from(key.publicKeyBase64, 'base64')
  return bytes.length === ED25519_PUBLIC_KEY_BYTES ? new Uint8Array(bytes) : null
}

export function verifyEd25519(
  message: string,
  signature: Uint8Array,
  publicKey: Uint8Array
): boolean {
  try {
    return nacl.sign.detached.verify(new TextEncoder().encode(message), signature, publicKey)
  } catch {
    return false
  }
}

/** Signature assets live beside the artifact on the same Kairo release base. */
export function getUpdateSignatureUrl(feedUrl: string, artifactFilename: string): string | null {
  if (!isKairoReleaseDownloadUrl(feedUrl) || !isSafeArtifactFilename(artifactFilename)) {
    return null
  }
  return `${feedUrl.replace(/\/+$/, '')}/${encodeURIComponent(artifactFilename)}.sig`
}

function isSafeArtifactFilename(filename: string): boolean {
  return filename.length > 0 && !filename.includes('/') && !filename.includes('\\')
}

function failure(
  reason: UpdateSignatureFailureReason,
  coded: UpdaterCodedMessage,
  detail?: string
): UpdateSignatureVerdict {
  return { ok: false, reason, coded, ...(detail ? { detail } : {}) }
}

const FAILURE_COPY = {
  'missing-signature': 'updateSignatureMissing',
  'malformed-signature': 'updateSignatureInvalid',
  'unknown-signing-key': 'updateSignatureUnknownKey',
  'signature-mismatch': 'updateSignatureInvalid',
  'artifact-unreadable': 'updateSignatureUnreadable',
  'version-not-newer': 'updateSignatureNotNewer',
  'untrusted-feed': 'updateSignatureUntrustedFeed'
} as const

export type VerifyKairoUpdateSignatureInput = {
  artifactPath: string
  artifactFilename: string
  /** Active electron-updater feed base; must be a Kairo release download URL. */
  feedUrl: string | null
  /** Manifest version; the signed line must carry exactly this value. */
  targetVersion: string
  runningVersion: string
  /** Artifact platform baked into the signed line; defaults to this runtime. */
  platform?: string
  /** Explicit pinned-build jumps may intentionally downgrade from the release feed. */
  allowDowngrade?: boolean
  fetchSignature: (url: string) => Promise<string | null>
  keys?: readonly KairoUpdateSigningKey[]
}

/**
 * Fails closed: a missing, unknown-key, mismatched or non-newer artifact is never installable.
 * Callers must not treat an unsuccessful verdict as a transient skip.
 */
export async function verifyKairoUpdateSignature(
  input: VerifyKairoUpdateSignatureInput
): Promise<UpdateSignatureVerdict> {
  const platform = input.platform ?? resolveUpdatePlatform()
  // The manifest version is signed, so a missing/blank one cannot be matched to a release line.
  if (!input.targetVersion.trim() || !platform.trim()) {
    return failure('version-not-newer', updaterCodedMessage(FAILURE_COPY['version-not-newer']))
  }
  if (!input.allowDowngrade && compareVersions(input.targetVersion, input.runningVersion) <= 0) {
    return failure('version-not-newer', updaterCodedMessage(FAILURE_COPY['version-not-newer']))
  }
  if (!input.feedUrl || !isKairoReleaseDownloadUrl(input.feedUrl)) {
    return failure('untrusted-feed', updaterCodedMessage(FAILURE_COPY['untrusted-feed']))
  }
  const signatureUrl = getUpdateSignatureUrl(input.feedUrl, input.artifactFilename)
  if (!signatureUrl) {
    return failure('untrusted-feed', updaterCodedMessage(FAILURE_COPY['untrusted-feed']))
  }

  let artifactSha512: string
  try {
    artifactSha512 = await sha512HexOfFile(input.artifactPath)
  } catch (error) {
    return failure(
      'artifact-unreadable',
      updaterCodedMessage(FAILURE_COPY['artifact-unreadable']),
      error instanceof Error ? error.message : String(error)
    )
  }

  let signatureText: string | null
  try {
    signatureText = await input.fetchSignature(signatureUrl)
  } catch {
    signatureText = null
  }
  if (signatureText === null) {
    return failure('missing-signature', updaterCodedMessage(FAILURE_COPY['missing-signature']))
  }

  const envelope = parseUpdateSignatureEnvelope(signatureText)
  if (!envelope) {
    return failure('malformed-signature', updaterCodedMessage(FAILURE_COPY['malformed-signature']))
  }
  const keys = input.keys ?? KAIRO_UPDATE_SIGNING_KEYS
  const key = keys.find((candidate) => candidate.kid === envelope.kid)
  const publicKey = key ? decodeUpdatePublicKey(key) : null
  if (!publicKey) {
    return failure('unknown-signing-key', updaterCodedMessage(FAILURE_COPY['unknown-signing-key']))
  }

  const message = canonicalUpdateSignatureMessage({
    kid: envelope.kid,
    version: input.targetVersion,
    platform: input.platform ?? resolveUpdatePlatform(),
    sha512Hex: artifactSha512,
    filename: input.artifactFilename
  })
  if (!verifyEd25519(message, envelope.signature, publicKey)) {
    return failure('signature-mismatch', updaterCodedMessage(FAILURE_COPY['signature-mismatch']))
  }
  return { ok: true, kid: envelope.kid }
}
