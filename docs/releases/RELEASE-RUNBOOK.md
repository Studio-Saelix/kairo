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
   `config/release-please/.release-please-manifest.json`.
3. An owner merges the release pull request. This is the only human release step.
4. On that merge push, the same workflow reads the new `package.json` version, confirms the commit
   is the merged release pull request, and creates the annotated tag `v<version>` with the message
   `Kairo release <version>`. It refuses to move or reuse an existing tag.
5. The tag push starts `Release Linux`. It checks the tag against `package.json`, builds x64 and
   arm64 AppImage and deb packages, signs every artifact with the committed update key, verifies
   the signatures, creates a draft GitHub release, verifies the downloaded drafts, and only then
   publishes the release.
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
   only for signing Linux artifacts.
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
merge a release-relevant pull request: a rebased PR has no single merge or squash commit for the
filter to identify. Upstream sync pull requests use a merge commit, because the sync commit must
stay a merge commit and must never be squashed. The title check does not depend on the merge
method.

Version rules are release-please's default rules with `bump-minor-pre-major` on: a breaking change
is minor while the major is `0`, a feature is minor, and every other parsed type is patch.

## Upstream syncs and upstream noise

release-please walks the GraphQL commit history reachable from `main`. It does not follow first
parents, and the upstream project documents that it does not support filtering merged branch
commits or merge commits (`googleapis/release-please#2476`, `#1533`). A normal sync merge therefore
exposes every upstream conventional commit to release-please.

Kairo runs release-please through `config/release-please/run.mjs`. Its commit iterator keeps only:

- the merge or squash commit of a Kairo pull request (`pullRequest.mergeCommitOid === sha`), and
- commits pointed at by a Kairo annotated release tag with the `Kairo release` subject.

Upstream commits have no pull request in this repository. Commits made on a sync branch have the
sync pull request association but are not its merge commit. The sync merge commit itself is kept,
and the runner hands release-please its pull request title instead of the `Merge pull request` text.
The title is one conventional commit line in the changelog, and it supports every allowed type,
including a breaking `!`. A sync only cycle therefore records one `chore(sync)` maintenance line and
at most a patch bump; upstream features and breaking changes cannot become Kairo features or a Kairo
major bump.

Use this sync shape:

1. Merge the upstream tag into the sync branch with a real merge commit. Do not squash or rebase it.
2. Open the sync pull request with a title such as `chore(sync): sync upstream v1.4.287`.
3. Merge the sync pull request with a merge commit. Do not use squash for a sync.
4. Update `upstream.baseTag` and `upstream.baseVersion` in the policy file, and merge that change
   through the normal pull request path.

`commit-search-depth` is not a fix for this. It only limits how far release-please walks; it does
not remove the commits a merge brought in. It is raised to 1500 because a large sync can consume
the default 500 before release-please reaches the last release commit. The filter itself is run by
`config/release-please/self-test.mjs` against the installed release-please before the release job
writes anything.

## Release tags and the guard

The release guard requires a tag that equals `v` plus `package.json` exactly, is annotated, and has
a message starting with `Kairo release`. It also requires the checkout to be that tag's commit and
refuses a version inside the reserved `1.4.x` line or outside `kairoLine.major`.

release-please's default tags are lightweight and do not satisfy the guard. The `Release please`
workflow creates the annotated tag itself after a merged release pull request, but only when
`CHANGELOG.md` already has the version section. It never moves an existing tag, and it refuses an
existing tag that is not an annotated `Kairo release` tag.

The compatibility selector counts only annotated tags whose message starts with `Kairo release`.
Inherited and future upstream tags stay out of Kairo's release history even when their version
numbers are higher.

The initial `v0.1.0` tag is the exception: create it once with the current manual flow before this
automation is merged. Do not merge the automation pull request before `v0.1.0` exists.

## Release Linux workflow

`release-linux.yml` triggers on a pushed `v*` tag and on a manual dry run. The manual dry run needs
an existing tag and may sign with an uncommitted key only when that option is explicit.

- `build-linux` runs on native x64 and arm64 runners, builds and signs both architectures, and holds
  `KAIRO_UPDATE_SIGNING_KEY`.
- `release` uploads the signed artifacts to a draft GitHub release. If the release is already
  published, it logs that and exits without changing it.
- `verify-release` downloads the draft assets with a write token because drafts are not readable
  otherwise, and verifies each signature against the committed update key.
- `publish-release` runs only after verification. It checks that every expected Linux asset is
  present and uploaded, then flips the draft to published. It never touches an already published
  release, so a rerun after publication is a no-op.
- `refresh-changelog-feed` is optional. It depends on publication, never the reverse, and is marked
  `continue-on-error`. A missing generator, a generator failure or an upload failure cannot block a
  release. Publishing the feed to the app's content feed branch is separate content feed work.

A failed build, signature check or asset check leaves the release unpublished and fails the run.
Rerun the same tag workflow after the fix; do not create a new tag or release for the same version.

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
- `versioning/create-release-tag.test.mjs`: annotated tag creation, idempotent rerun, refusal to
  move an existing tag.
- `release-please/kairo-commit-filter.test.mjs` and
  `config/release-please/self-test.mjs`: upstream commits are dropped and a sync merge is one line.
- `publication/publish-verified-release.test.mjs`: incomplete drafts stay private and published
  releases are never modified.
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
