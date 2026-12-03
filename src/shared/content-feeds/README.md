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

The unsigned changelog and model list are read from `main`. The signed nudge feed and its detached
signature are read from the `content-feed` branch that the signing workflow publishes. The branch
is not protected, so other repository writers can also replace it; see Publication trust boundary.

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
- A signed feed is accepted once for both the nudge and its rollout. Future-dated, expired, older,
  or equal-issuance-different-bytes feeds are refused, so an older replay cannot apply either part.
- A signed rollout override is cached with its expiry. An expired cached override is dropped at
  launch, rechecked on every read, and live consumers are told when it lapses. The newest accepted
  kill switch stays in force until its own expiry, so a failed fetch cannot lift it.
- The publisher records the source commit and issuance, refuses stale or conflicting input, and
  updates the ref conditionally with a lease instead of a blind force push.

## Policy flags

`src/shared/application-external-services-policy.ts` holds the switches:

- `APPLICATION_CHANGELOG_CONFIGURED` is on because the tracked changelog file exists.
- `AGENT_CLI_REMOTE_REQUIREMENTS_CONFIGURED` is on because the tracked model list exists.
- `APPLICATION_PROMOTIONAL_CONTENT_CONFIGURED` stays off until the first automatic signing run has
  published and verified `content-feed`/`src/shared/content-feeds/nudge.json.sig`. After that run
  succeeds, the owner flips this flag to true in a one line change. Nothing else in this repository
  turns the feed on.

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
that is separate from update artifacts. **The Linux update signing seed is never used for content.**

`src/shared/content-feeds/content-feed-signing-keys.json` holds the dedicated content-feed keyring;
it currently trusts `kairo-feed-1`. The matching private seed exists only as the environment secret
`KAIRO_CONTENT_FEED_SIGNING_KEY` in the GitHub environment `content-feed-signing`, which is
restricted to `main`. Nobody can read the seed back.

`.github/workflows/sign-content-feed.yml` runs automatically when `main` gets a change to
`src/shared/content-feeds/nudge.json`, the signer, its validator, the workflow, or the keyring, and
can also be dispatched by hand. It:

1. Validates the tracked feed and signature against the app contract with Node built-ins only:
   strict keys, versions, rollout entries, `issuedAt` and `expiresAt`, the 256 KiB feed cap, the
   4 KiB signature cap, and a five minute future-issuance skew.
2. Signs the feed with `kairo-feed-1` and verifies the detached signature against the committed
   content-feed keyring, failing closed on any mismatch.
3. Publishes the verified pair and a provenance file to the `content-feed` branch. It refuses a
   stale issuance and an equal issuance with different bytes, and updates the ref with a lease.
4. Never runs on a pull request, a fork, or another branch, never pushes `main`, never runs a
   dependency install or repository package script beside the secret, and never prints the seed.

After the feed change merges, no human step is needed for publishing. The app reads the new feed
and signature from `content-feed` on its next poll. Every feed sets `issuedAt` and `expiresAt`, and
no campaign may omit them.

## Publication trust boundary

The `content-feed` branch and a like-named tag do not exist until the first successful run. That run
creates the branch with the workflow token. The branch is not protected: any repository writer or
workflow with `contents: write` can create, replace, or delete it. That can deny service or replay
an older valid pair. The client refuses arbitrary changed bytes without a valid signature from the
dedicated key, but if the seed is exposed it has no extra proof that signed content passed `main`.
Restrict the ref to the publishing identity when the repository supports it.

The required PR check is not an independent boundary for code that receives the feed seed. A pull
request can change the signer, its validator, the workflow, and the check that enforces them, and a
writer with merge authority can land both. The protected environment only ensures the seed is
available to a main-only job. The owner chose automatic signing without an approval step, so review
those files with that boundary in mind.

To sign locally for a rehearsal, use the same dedicated seed:

```sh
KAIRO_CONTENT_FEED_SIGNING_KEY=... node config/scripts/release/sign-content-feed.mjs src/shared/content-feeds/nudge.json
```

`--verify` checks the signature without the seed.

## Pending verification

The rendered what's new panel still needs a visual check in the release rehearsal, with a populated
`src/shared/content-feeds/changelog.json` and a real update offer.
