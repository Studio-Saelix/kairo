# Kairo release runbook

Kairo versions its own product line. The scheme is plain SemVer `MAJOR.MINOR.PATCH`; the current
line starts at `0.1.0` after the reset away from the inherited upstream `1.4.x` releases.

The single tracked record of the upstream base is
`src/shared/app-lifecycle/identity/kairo-version-policy.json`. It also records Kairo's current
product major (`kairoLine.major`, now `0`) and the reserved inherited upstream line (`1.4.x`,
covering every patch and prerelease). Release ordering treats the whole `1.4.x` line as older than
any Kairo line version, then compares SemVer inside a line. `package.json` is the only source of the
version being released.

Kairo's own line must never use the reserved `1.4.x` versions. The release guard refuses a package
version inside that line, and refuses a package version outside `kairoLine.major`, so the two lines
cannot collide even after a later upstream `1.4.287` or `1.4.0-rc.1` tag.

## Automated flow

1. A conventional pull request merges to protected `main`.
2. The `Release please` workflow runs on the `main` push. It keeps one release pull request open
   with the next version, the changelog entry and the updated
   `config/release-please/.release-please-manifest.json`. `always-update` refreshes its branch even
   when the rendered notes did not change. The runner checks that the branch base is the same commit
   its notes came from and records that snapshot in the pull request body. If another merge landed in
   between, the check fails, no snapshot is recorded, and the next main push regenerates the branch
   from the newer snapshot. The tag step rejects a merged release pull request whose recorded
   snapshot is not its merge base.
3. An owner merges the release pull request. This is the only human release step.
4. On that merge push, the same workflow reads the manifest at the event commit, finds the
   first-parent commit that introduced that version, and proves it is the merged App release pull
   request with the exact branch, head repository, base and author. It also requires the release
   branch to contain current `main`, the version change at that merge, and the changelog section at
   that merge, not at a later HEAD. It creates the annotated tag `v<version>` on that exact commit
   and never moves an existing tag. A manual dispatch repeats the same checks, so a missed event is
   recoverable. An existing tag is accepted only when the same authorized release commit is proven.
5. The tag push starts `Release Linux`. A small resolve job checks the tag against `package.json`,
   records the tag's commit, and proves that commit is the merged App release pull request on the
   first-parent `main` line. The v0.1.0 bootstrap is the only exception. Build and publish check out
   that immutable commit, never the mutable tag ref. The build signs only after re-proving
   first-parent membership, then verifies the signatures. One serialized publish job downloads the
   draft, validates the manifests, signatures, hashes and `SHA256SUMS`, compares the complete live
   asset inventory and GitHub digests, and only then publishes.
6. The optional changelog feed refresh runs after publication. It cannot gate or fail the release.

`KAIRO_UPDATES_ENABLED` stays `'0'` in `release-linux.yml`; signed self update is not enabled by
this pipeline.

## One-time owner setup

The release pull request is opened by the org-owned `sencho-quartermaster` GitHub App. The default
`GITHUB_TOKEN` is not used because a pull request it opens does not trigger the required `PR checks
passed` workflow.

1. Confirm the App has repository permissions Contents write, Pull requests write and Issues read.
2. Install the App on `Studio-Saelix/kairo`.
3. In the GitHub environment `release-automation` (main branch only, no reviewers), add:
   - `APP_ID`: paste the App's Client ID. The workflow passes this value to
     `actions/create-github-app-token` as `client-id`, which is the supported input name. Do not
     paste the installation ID.
   - `APP_PRIVATE_KEY`: paste the complete PEM private key generated for the App, including the
     `BEGIN` and `END` lines.
4. Keep `KAIRO_UPDATE_SIGNING_KEY` where it is today. Only the tag driven build job reads it, and
   only after the release commit is proven to be on `main`. Manual dispatches are unsigned dry runs
   and never read it. The owner declined moving or replacing this repository secret, so it remains
   reachable by same-repository workflow refs that can run on the protected tag ruleset. Treat that
   as an accepted limit of the current setup, not as an environment-scoped secret.
5. Do not enable "Allow GitHub Actions to create and approve pull requests". The App token replaces
   that repository setting.
6. No release label setup is needed. The App has Issues read rather than write, so the runner
   identifies its open release pull request by branch in memory instead of writing a label.

Until both environment secrets exist, `Release please` fails in its first step with a message that
names the missing secret. It does not check out, tag, push or open a pull request in that state.

## Pull request titles and merge methods

`pr.yml` checks the pull request title in the required `PR checks passed` aggregate, and it runs
again on title edits. A title must be a conventional commit, for example:

- `feat(vault): add a workspace`
- `fix: stop a stale tag`
- `chore(sync): sync upstream v1.4.287`

The release pull request title `chore: release 0.2.0` is valid. Normal code pull requests may use
squash or a merge commit; the filter records one line per pull request either way. Do not rebase
merge a normal code pull request: a rebased PR has no single merge or squash commit for the filter
to identify. Upstream sync pull requests use a merge commit, because the sync commit must stay a
merge commit and must never be squashed. The release pull request itself may be merged with a merge
commit, squash or rebase; the tagger proves the landed version commit is associated with the merged
App pull request and applies the snapshot and changelog checks to that commit. The title check does
not depend on the merge method.

Version rules are release-please's default rules with `bump-minor-pre-major` on: a breaking change
is minor while the major is `0`, a feature is minor, and every other parsed type is patch.

## Upstream syncs and upstream noise

release-please normally walks every commit reachable from `main`. A sync merge brings the whole
upstream branch in through its second parent, so that history is not the Kairo release line.

Kairo runs release-please through `config/release-please/run.mjs`. It builds a deterministic
`git log --first-parent` range from the tag that exactly matches the manifest version to the event
commit. Only commits on that first-parent line can reach the changelog or the version. The run reads
the config, manifest and package from that same checked-out commit, so a push racing the API cannot
mix versions or history. It fails closed when that tag is missing, cannot be peeled, is not on the
first-parent line, or names a different manifest or package version. A higher annotated tag
elsewhere is never used as the boundary.

For each commit that names a pull request, the runner reads the pull request from the REST API and
uses its title and body only when the pull request targets `main` and its head repository is this
repository. A squash or merge commit keeps its commit body, including `BREAKING CHANGE` footers. A
`BEGIN_COMMIT_OVERRIDE` block in a verified pull request body still works, but the body is cleared
before release-please sees it, so an unverified association cannot supply a second override. A fork
pull request, a different base or an unverified association cannot override the message.

The real #58 sync merge proves the range. The merge is `c871c648da88775fa9ffeb56c11b01f63032081e`,
its first parent is `6f813beef8987400f980111b02f44436b9b862a1`, and the full range between them adds
588 commits while the first-parent range adds exactly 1, the sync merge itself. Upstream feature
`af764a697f4` is in that 588 and never enters the Kairo line.

Kairo fixes landed on a sync branch are not on the first-parent line, so they are not picked up
automatically. Record them in one of two ways:

1. Land the fix as its own pull request merged to `main` at or after the sync merge. It then has a
   first-parent commit and reaches the changelog normally. This is the preferred path for a real
   product fix.
2. If the fix must stay inside the sync merge, add it to the sync pull request body under a
   documented `BEGIN_COMMIT_OVERRIDE` block, or add the release note by hand when preparing the
   release. The auto-generated line for the sync merge is only one entry, so a separate override or
   manual note is required for anything beyond that.

Use this sync shape:

1. Merge the upstream tag into the sync branch with a real merge commit. Do not squash or rebase it.
2. Open the sync pull request with a title such as `chore(sync): sync upstream v1.4.287`.
3. Merge the sync pull request with a merge commit. Do not use squash for a sync.
4. Update `upstream.baseTag` and `upstream.baseVersion` in the policy file, and merge that change
   through the normal pull request path.

The changelog lives at `docs/releases/CHANGELOG.md`, under an existing directory. release-please
creates and updates that file, and the tagger reads the same configured path. A new root
`CHANGELOG.md` would fail the root directory guard.

## Release tags and the guard

The release guard requires a tag that equals `v` plus `package.json` exactly, is annotated, and has
a message starting with `Kairo release`. It also requires the checkout to be that tag's commit and
refuses a version inside the reserved `1.4.x` line or outside `kairoLine.major`.

release-please's default tags are lightweight and do not satisfy the guard. The `Release please`
workflow finds the first-parent commit that introduced the manifest version and requires:
the version change in `package.json` and the manifest at that commit, the changelog section at that
commit, the release branch containing current `main`, and the merged App release pull request with
the exact branch, head repository, base and author. It creates the annotated tag on that commit and
checks an existing tag's peeled target against the same commit. It never moves an existing tag, and
it refuses an existing tag that is not an annotated `Kairo release` tag. Release pull requests may
be merged with a merge commit, squash or rebase. A stale release branch or a landed version commit
whose recorded snapshot is not its parent fails the tag step. The repository ruleset blocks updating
or deleting `v*` tags.

If a stale release pull request merges anyway, do not move or delete its tag. Revert the version
change and changelog entry through a normal pull request so the manifest returns to the previous
version, rerun `Release please`, and merge the refreshed release pull request. That regenerates the
notes and bump from the current first-parent history instead of stranding the omitted change.

The compatibility selector counts only annotated tags whose message starts with `Kairo release`.
Inherited and future upstream tags stay out of Kairo's release history even when their version
numbers are higher.

The initial `v0.1.0` tag is the exception: create it once with the current manual flow before this
automation is merged. That tag predates `config/release-please/.release-please-manifest.json`, so the
history boundary accepts the missing manifest only for `v0.1.0`; the package version, annotation and
first-parent checks still apply. Do not merge the automation pull request before `v0.1.0` exists.

## Release Linux workflow

`release-linux.yml` triggers on a pushed `v*` tag and on a manual dispatch. A manual dispatch is an
unsigned dry run: it builds and packages, stops before the release job, and never reads
`KAIRO_UPDATE_SIGNING_KEY`.

- `resolve-release` validates the tag against `package.json`, records the tag commit, and proves that
  commit is the merged App release pull request on the first-parent `main` line. The v0.1.0
  bootstrap is the only exception. Every later job checks out that immutable commit.
- `build-linux` runs on native x64 and arm64 runners, builds both architectures, re-proves
  first-parent membership, signs, and checks the local package, deb and manifest. Only a tag push
  signs.
- `release` uploads the signed artifacts to a draft GitHub release, generates `SHA256SUMS`, and
  outputs the GitHub release id. If the release is already published, it leaves it unchanged.
- `publish-release` is one serialized job across all tags. It installs the application dependencies,
  downloads the draft assets, validates both manifests, every listed hash, every `SHA256SUMS` entry
  and every signature, compares the complete live asset inventory and GitHub digests with the
  downloaded bytes, and only then flips the draft live. Publication has no separate verification
  artifact and no fresh dependency-free runner.
- `refresh-changelog-feed` is optional. It depends on publication, never the reverse, is marked
  `continue-on-error`, and only produces a read-only workflow artifact. A missing generator, a
  generator failure or an upload failure cannot block a release.

A failed build, signature check, hash check or inventory check leaves the release unpublished and
fails the run. A rerun of the same tag is safe: the single publish job verifies the same bytes again,
and an already published release is left unchanged. A full rerun can still rebuild, sign and verify
before publication decides there is nothing to do.

Distinguish two retry cases:

- A transient failure on an existing tag can be retried on the same tag. Re-run the original
  workflow run, because a rerun uses the original workflow definition from that run.
- A source or workflow fix needs a new version and a new tag. Do not move or delete the existing
  tag, and do not try to republish the same version from changed source.

The publish job serializes the latest-pointer decision across tags. The GitHub release editor has no
conditional write for asset replacement, so a person or automation outside this workflow must not
write to the same draft while it is publishing. Treat the draft release as single-writer from
creation through publication.

The publisher reads only the first 100 releases when it checks the existing release and the latest
pointer. That limit is sufficient for the current release cadence; it is documented here so a future
release volume can revisit it.

## Changelog feed (optional)

Changelog feed regeneration is intentionally not a release gate. The optional job runs after
publication, writes the regenerated feed to a workflow artifact, and never commits to `main`. The
tracked feed and its signing and publication path are owned by the content feed workflow.

## Rollback limits

- A published release cannot be replaced or edited. Cut a new patch version instead.
- A published tag is never moved or reused.
- The signed updater refuses an older version unless the user explicitly pins that build. The pin
  path is the only supported downgrade.
- Installing a build whose daemon protocol is older than the running one is refused while terminals
  and chats are live, because those sessions would be stranded.
- Installing a build before SQLite profile storage over a profile that already uses it is refused.

## First install and self update

The AppImage is the self update target once signed self update is on. The deb is for system package
installs. A user installs the first Kairo release manually from the release page: mark the AppImage
executable and run it, or install the deb with the system package manager.

Release builds compile signed self update off while `KAIRO_UPDATES_ENABLED` is `'0'` in
`release-linux.yml`. `0.1.0` and every release while the switch is off are installed by downloading
the AppImage or the deb package from the release page by hand. Replace the AppImage file, or install
the deb with your package manager. The first release with the switch on also needs one hand install;
after that the signed updater downloads later releases from the same repository, verifies the
Ed25519 signature and the version in the signed line, and installs only a strictly newer version.
Artifact signing and signature verification stay on in both cases.

## Existing 1.4.x installs

A build already on `1.4.x` keeps working and keeps its profile. It will not auto update to `0.1.0`:
the signed updater only installs a strictly newer version, and the old build predates the Kairo line
ordering. The owner must install the first Kairo release manually once. The same applies to a paired
remote server or managed runtime still on `1.4.x`; after the desktop moves, update that host
manually before relying on remote updates from it.

The new build adopts the existing profile in place. SQLite profile storage arrived in `1.4.214` and
is present in `0.1.0`, so no profile migration step is required.

An older `1.4.x` desktop must not connect to a managed host that already runs a Kairo line server.
That desktop predates the reset ordering, so it reads the Kairo server as older and can redeploy its
own `1.4.x` bundle over the host. Update the desktop to the Kairo line first. If that is not
possible, stop the Kairo server on the host and expect to redeploy it manually after the old
desktop disconnects.

## Verification

The release guard has a unit test at
`config/scripts/release/versioning/assert-release-tag.test.mjs`. It requires the tag to equal `v`
plus `package.json`, requires an annotated tag whose message starts with `Kairo release`, requires
`HEAD` to be that tag's commit, and refuses a package version inside the reserved `1.4.x` line or
outside `kairoLine.major`.

The release automation properties are pinned by tests under `config/scripts/release`:

- `workflow/release-automation-workflows.test.mjs`: environment, token permissions, action pinning,
  tag creation, publish ordering, optional job isolation and title gating.
- `versioning/create-release-tag.test.mjs`: the first-parent version change, stale release branch,
  changelog at the landed release commit, exact App pull request identity, existing tag authorization,
  idempotent rerun, and refusal to move an existing tag.
- `versioning/assert-release-commit.test.mjs` and `versioning/first-parent-history.mjs`:
  first-parent membership and the exact merged App release pull request, with the v0.1.0 bootstrap
  exception. Membership uses bounded rev-list counts instead of capturing the full SHA list.
- `release-please/kairo-commit-filter.test.mjs` and
  `config/release-please/self-test.mjs`: the first-parent range uses the exact manifest tag, fails
  closed without a usable tag, strips unverified pull request bodies, scopes overrides to verified
  same-repository pull requests, and keeps breaking footers. The self-test reads the version from
  the checkout instead of naming one, so merging a release pull request cannot break it. The
  `release_automation` PR job runs the same self-test on changes under `config/release-please/`,
  `config/scripts/release/` or either release workflow, and the required `PR checks passed`
  aggregate includes it.
- `publication/release-asset-identity.test.mjs` and
  `publication/publish-verified-release.test.mjs`: manifests, hashes, `SHA256SUMS`, complete live
  inventory and digests, re-verification on retry, no backwards latest pointer, incomplete drafts
  stay private and published releases are never modified.
- `pr-title/check-pr-title.test.mjs`: valid release and sync titles pass, unsafe titles fail.

CI runs the heavy `pnpm check:changed` gate. The Kairo line ordering and the version gates that
depend on it have tests next to their modules.

## Owner checklist

- [ ] `v0.1.0` is tagged the current way and published before this automation merges.
- [ ] `release-automation` exists with `APP_ID` (App Client ID) and `APP_PRIVATE_KEY`.
- [ ] The App has Contents write, Pull requests write and Issues read, and is installed on this repo.
- [ ] `KAIRO_UPDATE_SIGNING_KEY` remains available to the tag driven release workflow only.
- [ ] `KAIRO_UPDATES_ENABLED` stays `'0'` until a separate decision turns self update on.
- [ ] The first automated release is watched through publication and the release page is checked.
