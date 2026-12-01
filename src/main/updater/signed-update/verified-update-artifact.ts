/**
 * A download the signature gate verified for one exact pending artifact. It is deliberately not
 * persisted: a restart starts unverified, and a replacement download clears it before install.
 */
export type VerifiedUpdateArtifact = {
  version: string
  path: string
  kid: string
}

/** Install and quit-install paths must both prove the verdict still describes the pending artifact. */
export function isVerifiedUpdateArtifactForInstall(
  artifact: VerifiedUpdateArtifact | null,
  version: string,
  artifactPath: string | null
): boolean {
  return (
    artifact !== null &&
    version.length > 0 &&
    artifactPath !== null &&
    artifact.version === version &&
    artifact.path === artifactPath
  )
}
