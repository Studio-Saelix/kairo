# Kairo release runbook

Kairo versions its own product line. The scheme is plain SemVer `MAJOR.MINOR.PATCH`; the current
line starts at `1.0.0` after the reset away from the inherited upstream `1.4.x` releases.

The single tracked record of the upstream base is
`src/shared/app-lifecycle/identity/kairo-version-policy.json`. It also records the immutable range
of inherited upstream versions (`1.4.0` through the base version at reset). Release ordering treats
every inherited `1.4.x` version as older than any Kairo line version, then compares SemVer inside a
line. `package.json` is the only source of the version being released.

## Cut a release

1. Open a version bump PR that changes `package.json` to the release version. Update
   `firstKairoVersion` in the policy file only when starting a new product line, not for an ordinary
   bump.
2. Get the bump PR reviewed and merged to `main`. `main` must stay releasable.
3. Tag the merge commit: `git tag -a v<version> -m "Kairo release <version>"` using exactly the
   `package.json` version, then push the tag. The annotation marker is what keeps Kairo tags
   separate from inherited and future upstream tags.
4. The `Release Linux` workflow checks that the tag is exactly `v` plus `package.json` before it
   installs dependencies, builds, or signs anything. A mismatch fails the run.
5. The workflow builds x64 and arm64 AppImage and deb packages, signs every artifact with the
   committed update key, verifies the signatures, and creates a draft GitHub release.
6. An owner reviews the draft assets and publishes it. The workflow never publishes and never
   mutates a published release. Never move or reuse a published tag.

## First install and self update

The AppImage is the self update target. A user installs the first Kairo release manually from the
release page, marks it executable, and runs it. From then on the signed updater downloads later
releases from the same repository, verifies the Ed25519 signature and the version in the signed
line, and installs only a strictly newer version. The deb packages are for system package installs
and are not the self update path.

## Existing 1.4.x installs

A build already on `1.4.x` keeps working and keeps its profile. It will not auto update to `1.0.0`:
the signed updater only installs a strictly newer version, and the old build predates the Kairo line
ordering. The owner must install the first Kairo release manually once. The same applies to a paired
remote server or managed runtime still on `1.4.x`; after the desktop moves, update that host
manually before relying on remote updates from it.

The new build adopts the existing profile in place. SQLite profile storage arrived in `1.4.214` and
is present in `1.0.0`, so no profile migration step is required.

## Rollback limits

- A published release cannot be replaced. Cut a new patch version instead.
- The signed updater refuses an older version unless the user explicitly pins that build. The pin
  path is the only supported downgrade.
- Installing a build whose daemon protocol is older than the running one is refused while terminals
  and chats are live, because those sessions would be stranded.
- Installing a build before SQLite profile storage over a profile that already uses it is refused.

## Upstream sync

1. Fetch the upstream stable tag and merge it into a sync branch with a real merge commit. Never
   squash an upstream sync and never rebase it.
2. Resolve conflicts once and enable `rerere` so later syncs replay the resolutions.
3. Keep `package.json` on Kairo's version. Do not take the upstream package version.
4. Update `upstream.baseTag` and `upstream.baseVersion` in the policy file to the tag just merged.
   Leave `firstKairoVersion` and the inherited version range unchanged; they describe the reset, not
   the current upstream base.
5. Merge the sync branch to `main` with a merge commit.

Release tag selection ignores inherited and future upstream tags. Only annotated tags whose message
starts with `Kairo release` count as Kairo releases, so upstream tags stay out of Kairo's release
history even when their version numbers are higher.

## Verification

The release guard has a unit test at
`config/scripts/release/versioning/assert-release-tag.test.mjs`. The Kairo line ordering and the
version gates that depend on it have tests next to their modules. Run `pnpm check:changed` before
pushing, then let CI and the release workflow prove the rest.
