// The release pull request records the commit whose history produced its notes. The tagger requires
// that snapshot to equal the release merge's first parent, so a branch built from a newer main than
// the notes cannot be approved.
const SNAPSHOT = /<!--\s*kairo-release-snapshot:\s*([0-9a-f]{40})\s*-->/

export function releaseSnapshotMarker(sha) {
  return `<!-- kairo-release-snapshot: ${sha} -->`
}

export function extractReleaseSnapshot(body) {
  return SNAPSHOT.exec(body ?? '')?.[1] ?? null
}
