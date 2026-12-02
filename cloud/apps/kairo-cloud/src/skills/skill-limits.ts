/** Everything the skill surface enforces on a real stream, never on the client's counts. */
export const SKILL_LIMITS = {
  maxCompressedBytes: 40 * 1024 * 1024,
  maxExpandedBytes: 40 * 1024 * 1024,
  maxPayloadBytes: 32 * 1024 * 1024,
  maxFileBytes: 4 * 1024 * 1024,
  maxFiles: 512,
  maxManifestBytes: 1024 * 1024,
  maxPathBytes: 1024,
  maxPathDepth: 16,
  maxSegmentBytes: 255,
  maxReleaseNotesChars: 10_000,
  // The signed policy URL and the multipart post it authorizes.
  policyTtlMs: 15 * 60_000,
  // Multipart envelope allowance on top of the archive itself (fields, headers, trailing boundary).
  uploadEnvelopeBytes: 1024 * 1024,
  // The signed download URL: one object, GET only.
  grantTtlMs: 5 * 60_000,
  // A blob is only swept once every grant minted before the deletion has expired.
  deletedBlobGraceMs: 5 * 60_000,
  // A quarantine file with no pending row is a crash orphan; leave it alone for a while.
  orphanGraceMs: 60 * 60_000,
  maxPackagesPerAccount: 100,
  maxBytesPerAccount: 1024 * 1024 * 1024,
  windowMs: 60 * 60_000,
  shareReadsPerHour: 600,
  grantMintsPerHour: 120,
  writeLimitPerHour: 60,
  readLimitPerHour: 600
} as const

export type SkillLimitOverrides = Partial<Record<keyof typeof SKILL_LIMITS, number>>

export type SkillQuota = Readonly<{ maxPackagesPerAccount: number; maxBytesPerAccount: number }>
