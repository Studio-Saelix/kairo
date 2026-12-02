# Kairo content feeds

Kairo serves its three remote content feeds from tracked files in this repository. GitHub serves
them; there is no content server, deployment, or app release involved.

| Feed                       | Tracked file                                                  | App consumer                                                |
| -------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------- |
| What's new changelog       | `src/shared/content-feeds/changelog.json`                     | `src/main/updater/releases/updater-changelog.ts`            |
| Nudge and rollout campaign | `src/shared/content-feeds/nudge.json`                         | `src/main/updater/nudges/nudge-campaign.ts`                 |
| Agent model requirements   | `src/main/agent-cli-update/agent-cli-model-requirements.json` | `src/main/agent-cli-update/agent-cli-model-requirements.ts` |

## Origins and trust

Every feed URL resolves through `src/shared/content-feeds/kairo-content-feeds.ts` and must stay
inside `Studio-Saelix/kairo` on `github.com` or `raw.githubusercontent.com`. The guard test refuses
upstream Orca hosts and lookalike repositories. Changelog links and media must satisfy the same
guard, so a feed cannot send the app to another origin.

Feeds are untrusted input even though they live in this repository:

- Each response is limited to 256 KiB and five seconds.
- Changelog entries and the model list use strict schemas with bounded string and array lengths.
- The nudge feed uses a strict schema, an optional `expiresAt` timestamp, and a detached Ed25519
  signature. An unsigned, malformed, expired, or differently-labelled feed changes nothing.
- A feed cannot name an update artifact or another download origin. The updater keeps resolving
  releases through the existing Kairo release feed and signature gate.

## Policy flags

`src/shared/application-external-services-policy.ts` holds the switches:

- `APPLICATION_CHANGELOG_CONFIGURED` is on because the tracked changelog file exists.
- `AGENT_CLI_REMOTE_REQUIREMENTS_CONFIGURED` is on because the tracked model list exists.
- `APPLICATION_PROMOTIONAL_CONTENT_CONFIGURED` stays off until `src/shared/content-feeds/nudge.json.sig`
  is published. Turning it on is a one line change after the signature is committed.

## Generating the changelog

Release notes are the source of truth. After a release is published, run:

```sh
node config/scripts/content-feeds/generate-changelog-feed.mjs
```

The script reads `Studio-Saelix/kairo` releases from the GitHub API, keeps the newest 100 valid
entries, takes the first image only when it is hosted in this repository, and writes
`src/shared/content-feeds/changelog.json`. Use `--check` to fail when the tracked file is stale. Commit the
generated file on its own so the feed updates without an app release.

## Signing the nudge and rollout feed

The nudge feed can enable or kill features, so it uses the existing update signing key rather than
repository write access alone. Sign it with the same Ed25519 key that signs update artifacts:

```sh
KAIRO_UPDATE_SIGNING_KEY=... node config/scripts/release/sign-content-feed.mjs src/shared/content-feeds/nudge.json
```

The script writes `src/shared/content-feeds/nudge.json.sig` and prints the public key. Commit both files, then
set `APPLICATION_PROMOTIONAL_CONTENT_CONFIGURED` to true in a one line change. Set an `expiresAt`
on every campaign so an old file cannot be replayed indefinitely.

Owner step: the private seed exists only as the `KAIRO_UPDATE_SIGNING_KEY` GitHub Actions secret
and cannot be read back. After this branch merges, dispatch the `Sign content feed` workflow on
`main`. The job signs the tracked feed, verifies the signature against the committed keyring, and
uploads the resulting `.sig` as the `content-feed-signature` artifact. Download it, commit it beside
the feed, then flip the flag. The workflow is manual only, runs only on `main` in this repository,
has read-only contents permission, and never prints the seed. It does not create or rotate the
secret.

## Pending verification

The rendered what's new panel still needs a visual check in the release rehearsal, with a populated
`src/shared/content-feeds/changelog.json` and a real update offer.
