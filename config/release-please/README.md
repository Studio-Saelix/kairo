# Kairo release-please runner

`release-please` normally walks every commit reachable from `main`. Kairo keeps upstream syncs as
merge commits, so that history contains every upstream conventional commit the sync brought in.
The upstream project documents that it does not follow first parents and recommends squash merges
instead (`googleapis/release-please#2476`, `#1533`); its commit iterator is the GraphQL commit
history (`src/github.ts`, `mergeCommitsGraphQL`).

`run.mjs` wraps that client and keeps only commits that

- are the merge or squash commit of a Kairo pull request (`pullRequest.mergeCommitOid === sha`), or
- are pointed at by a Kairo annotated release tag (`Kairo release` subject).

Upstream commits have no pull request in this repository. Commits made on a sync branch have the
sync PR association but are not its merge commit. The sync merge commit itself is kept and its
conventional pull-request title becomes one changelog line.

`self-test.mjs` proves the split, the filter and the configured versioning against the installed
release-please package before a release job is allowed to write. The workflow installs this package
with `pnpm --dir config/release-please install --frozen-lockfile --ignore-scripts` so application
installs and release bundles do not acquire this dependency tree.
