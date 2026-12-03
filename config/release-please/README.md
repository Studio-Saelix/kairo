# Kairo release-please runner

`release-please` normally walks every commit reachable from `main`. Kairo keeps upstream syncs as
merge commits, so that history contains every upstream conventional commit the sync brought in.
The upstream project documents that it does not follow first parents and recommends squash merges
instead (`googleapis/release-please#2476`, `#1533`); its commit iterator is the GraphQL commit
history (`src/github.ts`, `mergeCommitsGraphQL`).

`run.mjs` replaces that iterator with a deterministic `git log --first-parent` range from the tag
that exactly matches the manifest version to the commit checked out for the event. It

- reads the config, manifest and package from that same commit, not live `main`,
- fails closed when the manifest tag is missing, cannot be peeled, is not on the first-parent line,
  or names a different manifest or package version,
- keeps the pull request title and the rest of the merge commit body, including breaking footers,
- applies a `BEGIN_COMMIT_OVERRIDE` block only for a pull request that targets `main` and whose head
  repository is this repository, then clears the body so release-please cannot read a second
  override from an association the runner did not trust,
- marks an open release pull request in memory only when its branch is exactly
  `release-please--branches--main`, its head repository is this repository, and its author is the
  release App,
- checks after writing that the release branch was built from the same commit as the notes, and
  records that snapshot in the pull request body for the tagger.

`always-update` is on, so an existing release pull request branch is refreshed even when its
rendered notes are unchanged.

Upstream commits and Kairo fixes made on a sync branch are on the second parent and stay out of the
range. Land a Kairo fix as its own pull request on `main` if it needs a changelog entry. If it must
stay inside the sync merge, record it in the sync pull request body override or add the release note
by hand. `docs/releases/RELEASE-RUNBOOK.md` documents the full sync shape.

The changelog path is `docs/releases/CHANGELOG.md`, under an existing directory, so the generated
release pull request does not add a new root file. The tagger reads the same path.

`self-test.mjs` proves the split, the filter, the configured versioning and the real #58 first-parent
counts against the installed release-please package before a release job is allowed to write. The
workflow installs this package with
`pnpm --dir config/release-please install --frozen-lockfile --ignore-scripts` so application
installs and release bundles do not acquire this dependency tree.
