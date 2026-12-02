# Kairo content feeds

Kairo serves its three remote content feeds from tracked files in this repository. GitHub serves
them; there is no content server, deployment, or app release involved.

| Feed                       | Tracked file                                                  | App consumer                                                |
| -------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------- |
| What's new changelog       | `src/shared/content-feeds/changelog.json`                     | `src/main/updater/releases/updater-changelog.ts`            |
| Nudge and rollout campaign | `src/shared/content-feeds/nudge.json`                         | `src/main/updater/nudges/nudge-campaign.ts`                 |
| Agent model requirements   | `src/main/agent-cli-update/agent-cli-model-requirements.json` | `src/main/agent-cli-update/agent-cli-model-requirements.ts` |

## Origins and transport

Every feed URL resolves through `src/shared/content-feeds/kairo-content-feeds.ts` and must stay
inside `Studio-Saelix/kairo` on `github.com` or `raw.githubusercontent.com`. The guard test refuses
upstream Orca hosts and lookalike repositories.

Feeds are untrusted input even though they live in this repository:

- Requests are fixed URLs with redirects rejected in the transport, credentials omitted, and no
  referrer. A response body is read in chunks and cancelled once it passes 256 KiB, so a fast or
  chunked body cannot allocate beyond the cap. The timeout is five seconds.
- Changelog entries and the model list use strict schemas with bounded string and array lengths.
- The changelog is **unsigned**. It is text only: media is dropped at the client, and a release
  notes link is used only when it is this repository's release-tag page for the entry's own version.
  Any other repository link falls back to the releases page. A changelog cannot name an update
  artifact or another download origin.
- The nudge and rollout feed uses a strict schema, a required `issuedAt` and `expiresAt`, and a
  detached Ed25519 signature. An unsigned, malformed, expired, older, or differently-labelled feed
  changes nothing.
- A signed rollout override is cached with its expiry. An expired cached override is dropped at
  launch, and an older signed payload never replaces a newer one. The newest accepted kill switch
  stays in force until its own expiry, so a failed fetch cannot lift it.

## Policy flags

`src/shared/application-external-services-policy.ts` holds the switches:

- `APPLICATION_CHANGELOG_CONFIGURED` is on because the tracked changelog file exists.
- `AGENT_CLI_REMOTE_REQUIREMENTS_CONFIGURED` is on because the tracked model list exists.
- `APPLICATION_PROMOTIONAL_CONTENT_CONFIGURED` stays off. Enabling the nudge and rollout feed is a
  separate owner decision that requires a dedicated content-feed key (see below).

## Generating the changelog

Release notes are the source of truth. After a release is published, run:

```sh
node config/scripts/content-feeds/generate-changelog-feed.mjs
```

The script reads `Studio-Saelix/kairo` releases from the GitHub API, keeps the newest valid entries,
drops media, and writes `src/shared/content-feeds/changelog.json`. It stops before the serialized
feed crosses the client's 256 KiB cap. Use `--check` to fail when the tracked file is stale. Commit
the generated file on its own so the feed updates without an app release.

## Signing the nudge and rollout feed

The nudge feed can enable or kill features, so it needs a detached Ed25519 signature from a keyring
that is separate from update artifacts. **The Linux update signing key must never sign content.**

The content-feed keyring is `src/shared/content-feeds/content-feed-signing-keys.json` and is empty
on purpose, so nothing verifies and the feed stays dormant. Enabling it is the owner's decision and
requires a dedicated content-feed key created in a protected environment, with its own
`KAIRO_CONTENT_FEED_SIGNING_KEY` secret and independent review. Do not reuse
`KAIRO_UPDATE_SIGNING_KEY`, repository-level secrets, or an unprotected branch workflow.

Once that separate key exists:

```sh
KAIRO_CONTENT_FEED_SIGNING_KEY=... node config/scripts/release/sign-content-feed.mjs src/shared/content-feeds/nudge.json
```

The script writes `src/shared/content-feeds/nudge.json.sig`, checks the derived public key against
the committed content-feed keyring, and prints it; `--verify` checks the signature itself. Commit
both files, then set `APPLICATION_PROMOTIONAL_CONTENT_CONFIGURED` to true in a one line change.
Every feed sets `issuedAt` and `expiresAt`, and no campaign may omit them.

## Pending verification

The rendered what's new panel still needs a visual check in the release rehearsal, with a populated
`src/shared/content-feeds/changelog.json` and a real update offer.
