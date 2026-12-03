// The release pull request records the commit whose history produced its notes. The tagger requires
// exactly one snapshot and that it equals the release merge's first parent.
const SNAPSHOT = /<!--\s*kairo-release-snapshot:\s*([0-9a-f]{40})\s*-->/g

export function releaseSnapshotMarker(sha) {
  return `<!-- kairo-release-snapshot: ${sha} -->`
}

export function extractReleaseSnapshots(body) {
  return [...(body ?? '').matchAll(SNAPSHOT)].map((match) => match[1])
}

export function extractReleaseSnapshot(body) {
  const snapshots = extractReleaseSnapshots(body)
  return snapshots.length === 1 ? snapshots[0] : null
}
