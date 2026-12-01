# ADR-0005: GitHub App with least privilege; bots keep acting as the owner

Status: proposed, 2026-11-30. Registration is an owner gate.

## Context

GitHub is the first production connector. Two things are needed from GitHub: repository events for installed repos, and a verified user identity to satisfy the trigger matcher (`actorId`, `botUserId`, `ownerUserId`) and the `fromOwner` rule. Existing Kairo bots do their repository work through the owner's local `gh` credentials; the cloud grants no repository write authority (`bot-preamble.ts:22`).

## Decision

Create one GitHub App with:

- permissions: metadata read, pull requests read, checks read;
- webhook events: `pull_request`, `pull_request_review`, `pull_request_review_comment`, `check_run`, `check_suite`, plus `installation` and `installation_repositories` for lifecycle state;
- installed only on the owner's account ("Only on this account");
- user authorization enabled (needed to prove identity and to list installations during a trip);
- no write permissions, and no `contents`/`actions` read, in v1.

Bots continue to act as the owner locally. The App is an event and identity source, not an actor.

Installations are bound to the account only through an owner-started trip: the callback confirms `GET /user/installations` with that trip's user token, and never trusts an `installation_id` from the query string. Stored GitHub user tokens are discarded once the numeric id, login and installation ids are recorded.

## Consequences

- A compromised cloud cannot write to repositories, which materially lowers the value of attacking it.
- Some future capabilities (bot comments as the App, review submission by the App) require a new owner decision and a permission change, which forces reinstalls.
- `ownerUserId` is the linked user's GitHub numeric id; `botUserId` is the App's own bot account (`<app-slug>[bot]`), not the owner — using one id for both makes every owner-opened PR fail the matcher's self-trigger check. A user who never connects GitHub cannot be the subject of a GitHub rule, which matches today's behaviour. GitHub user tokens are discarded once the identity is recorded.
- Installation scope is the owner's choice at install time; the service never enumerates beyond what the installation grants.

Full registration sheet: `cloud/docs/kc-001/github-app-requirements.md`.
