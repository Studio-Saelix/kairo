# Kairo Cloud architecture — KC-001 (draft for independent review)

Status: **proposal**, not approved. Author: Engineering Coordinator (EC).
Evidence baseline: `Studio-Saelix/kairo` `a18a39dd45d` (origin/main, 2026-11-30); upstream `stablyai/orca` `8e3b3eb6363`; discovery reports KC-A1…A5.
Audience: independent reviewers (architecture + security), then the owner.

This document decides how Kairo gets an independently operated cloud for connectors, identity and delivery, and what the minimum credible deployment is. It is written to be falsified: every claim about existing code carries a path, every decision carries its cost.

---

## 1. What the code actually contains (verified)

| Fact                                                                             | Evidence                                                                                                                                                                                                          |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The connector _client_ is intact in Kairo                                        | `src/main/connector-cloud/**` (~69 files); only test/branding strings changed since the fork (`git diff --stat 5126a8cd64b..HEAD -- src/main/connector-cloud` = +12/−12)                                          |
| The connector _service_ is not in either repo                                    | `cloud/README.md`: "The hosted service is run by Orca and is not in this repository; Orca talks to it only through this contract"                                                                                 |
| The wire contract is public and complete enough to implement against             | `cloud/packages/connector-contract/src/*` (~4.5k lines): paths in `connector-endpoints.ts`, deliveries in `delivery-messages.ts`, rules + `matchesTrigger` in `trigger-messages.ts`, hello in `hello-messages.ts` |
| One compile-time constant disables every hosted connector path                   | `src/shared/orca-cloud-policy.ts` `ORCA_HOSTED_CLOUD_CONFIGURED = false` → `getOrcaCloudAuthConfig()` unconfigured → `createConnectorCloud()` returns `null`                                                      |
| The desktop mints its connector token from the _auth_ service, not the connector | `POST {api}/v1/desktop/auth/connector-token`, body `{machineId, hostKey?}` → `{connectorToken, expiresAt}`; token carries `(sub, mid)` = (account, machine)                                                       |
| Matching happens cloud-side                                                      | `matchesTrigger` (`trigger-messages.ts:212`) is shared contract code; the host re-checks rule ownership locally (`connector-triggers.ts`)                                                                         |
| Relay and push servers are in-repo; identity service is not                      | `cloud/apps/relay` (+ ingress), `cloud/apps/push`; `login.onorca.dev` is absent from both repos                                                                                                                   |
| `cloud/apps/connector-wake` is Cloudflare-only and useless alone                 | Durable Object + wrangler; long polling is a supported fallback                                                                                                                                                   |
| Licence permits a hosted fork with the notice kept                               | MIT, © Lovecast Inc.; no trademark grant for the Orca name                                                                                                                                                        |
| Kairo is 488 upstream commits behind; `cloud/` differs from upstream by 11 files | KC-A1 §1, KC-A2 §5                                                                                                                                                                                                |

Consequences: we are **not** self-hosting an existing connector backend (it does not exist publicly), and we are **not** inventing a new client protocol. We implement the published contract ourselves.

---

## 2. Decision: contract-preserving hybrid replacement

Replace only the three things that are missing, behind the interfaces Kairo already speaks:

1. **Identity service** — the `/v1/desktop/auth/*` surface (authorize, session, refresh, capabilities, profile, org, logout, connector-token), plus a JWKS the relay and wake services can trust later.
2. **Connector service** — `/v1/connector/*` for hello, poll, acks, events, and the GitHub link/connect routes, with the contract's delivery semantics.
3. **GitHub ingress** — a GitHub App webhook receiver that verifies signatures, normalizes to the contract's `ConnectorSourceEvent`, runs the shared matcher, and enqueues `trigger` deliveries.

Reuse as-is or later: upstream `cloud/apps/relay` (needs our issuer + JWKS and admin configuration), upstream `cloud/apps/push` (needs APNs/FCM credentials — out of scope), the contract package (imported, never copied).

Rejected alternatives:

- **Self-host the upstream cloud wholesale** — impossible: the connector service, auth service, Terraform and broker are in a private repo. What is public is relay, push and the wake worker, none of which serve connectors.
- **Build a new connector protocol and a new client path** — duplicates 4.5k lines of contract, breaks the existing Add Apps UI and every existing bot, and guarantees upstream drift.
- **Run Orca's hosted service with Kairo credentials** — violates the objective outright.
- **Put Composio in the critical path** — Composio events themselves require Orca's cloud ingress today (`composio-events-ingress.ts`), so it cannot be the v1 backbone. It stays optional.

---

## 3. Service topology

One deployable, three internal modules, plus Postgres. Not three microservices: the workload is a few hundred events/day for one team, and a single image is cheaper to operate, back up and reason about (constraint: resource-efficient, Compose-first, no Kubernetes).

```
                    GitHub App (Studio Saelix)
                            │ webhooks (HMAC)
                            ▼
   browser ──►  ┌──────────────────────────────┐
   (sign-in)    │  kairo-cloud (one image)      │
                │                              │
                │  auth     connector   github │
                │  ────     ─────────   ────── │
                │  OAuth2   hello/poll  webhook│
                │  PKCE     acks/events ingest │
                │  tokens   deliveries  match  │
                └──────────────┬───────────────┘
                               │ SQL
                        ┌──────▼──────┐
                        │ PostgreSQL  │  queue + identity + links
                        └─────────────┘
                               ▲
                               │ long poll (HTTPS, Bearer connector token)
                     Kairo desktop on the owner's host
                               │
                               └── existing automations → existing bots → local agent
```

- **auth**: account sign-in, session issuance/rotation, machine registration, connector-token mint, capability flags, JWKS.
- **connector**: hello snapshot, rule storage, long poll, acks, delivery queue, GitHub link state, connect trips, events/replies (v1: accept and persist, minimal processing).
- **github**: App installation tracking, webhook verification, normalization, matching, enqueue.

They share one process and one transaction boundary. Module boundaries are directories, not network hops.

**Extension boundary for Miotsu/Sencho (Workstream G):** a future source is (a) a webhook receiver that normalizes into `ConnectorSourceEvent`, (b) rows in the same delivery queue, (c) bot rules already express it as a `source` string. Nothing else in the service needs to change, and no Kairo client change is needed for a new source we serve with the same delivery kinds. We will not build speculative Miotsu/Sencho code now.

---

## 4. Stack

| Choice               | Decision                                                                                                     | Why                                                                                               |
| -------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| Language             | TypeScript on Node 24                                                                                        | same as `cloud/` and the contract package; one type system end to end                             |
| HTTP                 | Hono + `@hono/node-server`                                                                                   | already used by `cloud/apps/relay` and `cloud/apps/push`; small, no codegen                       |
| Validation           | `zod` schemas from `@orca-cloud/connector-contract`                                                          | reusing the contract _is_ the compatibility guarantee                                             |
| DB                   | PostgreSQL 17                                                                                                | durable queue, JSONB payloads, `LISTEN/NOTIFY`, mature backup story; matches relay/push precedent |
| DB access            | `pg` with plain SQL + versioned migrations                                                                   | no ORM; the schema is small and reviewed by hand                                                  |
| JWT                  | `jose` (ES256, JWKS endpoint)                                                                                | standard, auditable; needed for relay/wake compatibility later                                    |
| Password hashing     | Node `crypto.scrypt` (N=2^15, r=8, p=1)                                                                      | no native dependency, no ARM64 build risk                                                         |
| HTTP client (GitHub) | built-in `fetch`                                                                                             | no dependency                                                                                     |
| Testing              | `vitest` + `node:test` interop, contract fixtures from `cloud/packages/connector-contract/src/test-fixtures` | fixtures already exist for webhooks and deliveries                                                |
| Container            | `node:24.22.2-alpine` multi-arch, non-root, read-only rootfs where possible                                  | match `cloud/` pins; verify `linux/arm64` digest at build time                                    |

Explicitly rejected: Redis, Kafka, RabbitMQ (Postgres `SKIP LOCKED` + `NOTIFY` covers the workload), an ORM, a second language, Kubernetes.

---

## 5. Identity model

Several teams, each apart from the others ([ADR-0013](./adr/0013-teams-and-connected-computers.md)). For now a team has one member.

- **Team** — id, name, created. Owns the hosts, work and shares of its members, through `team_members`. The oldest account's team answers to the configured organization id, because the client drops its list of shared artifacts when that id changes.
- **Account** — belongs to one team. Fields: id, email, display name, password hash (scrypt), **mandatory** TOTP secret, disabled flag, created/last-login timestamps. Accounts are created by an operator CLI inside the container (`kairo-cloud account create --team <name>`), which creates its team too, never by a public sign-up form.
- **Session** — OAuth2 authorization-code + PKCE. The desktop sends `client_id`, `response_type=code`, `redirect_uri`, `scope`, `nonce`, `state`, `code_challenge`, `code_challenge_method=S256` and `local_profile_id` (`profile-cloud-pkce.ts:106-118`). `machine_label`, `machine_platform` and `sign_in_from` appear **only** on the paired-host sign-in builder and must be optional (`orca-account-server-sign-in.ts:108-126`); requiring them rejects desktop sign-in. Accept `client_id` `orca-desktop` with scope `openid profile email offline_access`, and the loopback `http://127.0.0.1:<port>/auth/callback`. One-use codes, 60 s lifetime, bound to `client_id`, redirect URI, nonce, state and the PKCE challenge.
- **Redirect policy** — a per-client allowlist, `http://127.0.0.1:<port>/auth/callback` only for the desktop client. Any other `redirect_uri` renders an error page, never a redirect. `local_profile_id` and `machine_label` are display-only, escaped untrusted text.
- **Approval** — every authorize requires an interactive step that shows whatever label the request carries and a short user code; a browser cookie alone never completes a flow (RFC 8252 §8.5). Sign-in itself requires password + TOTP.
- **Tokens** — access token: ES256 JWT, 15 min, `aud=kairo-cloud-api`, `iss` checked, algorithm pinned; refresh token: opaque 32-byte random, hashed (SHA-256) at rest, rotating. **Reuse within 60 s returns the same successor** — the client replays once after an ambiguous failure and only a successor session keeps it signed in (`profile-cloud-session-refresh.ts:133-134`); any other reuse revokes the session family and answers `401 {error:'invalid_refresh_token'}`. Session response shape is the client's (`profile-cloud-client.ts:159-171`): `expiresAt`, `cloud.linkedAt` and `capabilities.refreshedAt` are **epoch milliseconds**; `cloud.userId` and `cloud.cloudProfileId` are stable across refresh, and `cloud.userId` is the same string as the connector token's `sub` (`connector-token-mint.ts:106-108`).
- **Revocation** — disabling an account, signing out or unlinking revokes its session families and machines. A session family is tied to one machine at its first connector-token mint, so revoking a machine ends its sign-in and key too; only a sign-in made after the revoke, and less than 10 minutes old, brings the machine back. Connector requests join `accounts.disabled_at` and `machines.revoked_at`; a held poll re-checks before handing out a delivery, so revocation outlives neither the hold nor the token window silently.
- **Machine** — `(account_id, machine_id)` where `machine_id` is the desktop's per-install id. Registered at first connector-token mint; carries name, platform, created/last-seen, revoked flag.
- **Host key proof (mandatory in v1)** — capabilities advertise `connector.hostKey`, so the client signs an Ed25519 proof over `orca-connector-host-proof/v1\nuserId\nmachineId\npublicKey\nsignedAt\nnonce\nmint|reset` (`connector-host-key.ts:121`). The mint verifies the signature, a ±120 s window (answering `host_proof_stale` with `serverTime` so the client learns the offset), a single-use nonce store of at least that window, and a first-use (TOFU) binding of public key → `(account, machine)`. A different key is `host_key_mismatch`; per-account key count is capped (`host_key_limit`); `reset` is accepted only when **the requesting session itself** was created within 10 minutes, else `recent_sign_in_required` (an account-wide freshness check would let any live session reset a machine after someone else signed in). A first key binding for a machine is held to the same session-age gate. This costs no client change and closes the practical hole, with one residual: a stolen _fresh_ session can still first-bind a machine id that has no key yet, because the protocol cannot prove machine identity before a key exists. That is accepted, audited, and alerted on.
- **Connector token** — ES256 JWT, 5 min, claims `{sub: accountId, mid: machineId, aud: 'kairo-connector', purpose: 'connector', iss, iat, exp, jti}`. Minted only against a live session, a registered machine and a verified host proof. The connector service verifies signature, `iss`, `aud`, `purpose`, `exp` and current machine state — this is the only identity the connector routes trust.
- **Capabilities** — `flags: { 'connector.hostKey': true }` plus `refreshedAt`. No team policy, no console origin, no `relay.use`. Every flag we set is a promise; an absent flag is the client's existing default.
- **Concurrency limits** — scrypt runs under a small global semaphore (a 32 MiB hash per attempt is a memory-exhaustion lever on a 4 GB host), plus per-account and per-IP backoff.
- **Server sign-in** — `/v1/server-sign-in/requests` (start, poll, close, confirm) and the approval page `/connect/<id>`, as ADR-0013 decides. A request lasts 5 minutes and works once. Its page always asks for an authenticator code, and unless a desktop signed in to the same account confirmed the request, it warns and asks for the code on the server's screen. The link never carries that code, and five wrong ones close the request. The paste-a-code form of `orca-server` on `/authorize` stays refused.

Authorization: every connector request is scoped by the token's `(sub, mid)`. There is no route that takes a machine id from the body. GitHub links are account-scoped; installations are account-scoped and filtered by `bot.sharedAppWorkspaces` sent in the hello — the hello may narrow access, never extend it. When an account links several GitHub identities, the **oldest link** is `ownerUserId` for `fromOwner`; the others are members.

Why not an off-the-shelf IdP (Zitadel/Keycloak/Authentik/Ory): the desktop expects Orca-specific endpoints, an Orca-shaped session object, a connector-token mint with `(sub, mid)` semantics, and capability flags. An external IdP would still need a bespoke adapter service in front — that adapter is 80% of the work and adds an operational dependency, a second database, and a second upgrade path. We do use standard primitives (OAuth2 code+PKCE, JWT/JWKS, scrypt, TOTP), so replacing the auth module with an OIDC provider later stays possible behind the same endpoints. This is recorded as ADR-0004 and is a decision the owner may overrule at the gate.

---

## 6. Connector service: the wire we must speak

All routes take `Authorization: Bearer <connector token>`. Errors are `{error, reason?, message?}` with the contract's codes; `409 hello_required` for a stale `helloRev`; `401` forces one token re-mint on the client.

| Route                                                                              | v1 behaviour                                                                                                                                                                                                                                     |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PUT /v1/connector/hello`                                                          | Replace the host's bot and rule snapshot atomically; allocate a new monotonically increasing `helloRev`; return `{helloRev, features:[...]}`. Unknown rule fields are dropped, never the hello.                                                  |
| `POST /v1/connector/poll`                                                          | Long poll (hold ≤ 50 s). Return queued deliveries for `(sub, mid)`, at most 20 and ≤ 8 MiB; `unsettled` only in the first poll after a hello; `serverNow`; `holdMs`.                                                                             |
| `POST /v1/connector/acks`                                                          | `received` stops the 30 s lease; `done` settles (first `done` wins) and releases the conversation's next delivery. Answers **204**; the client parses its answer as `undefined`.                                                                 |
| `POST /v1/connector/events`                                                        | Accept batches, keep only the `snapshot` high-water mark per `helloRev`, return 204. Event bodies are not retained.                                                                                                                              |
| `POST /v1/connector/replies`                                                       | Accept and keep only settlement fields (delivery id, outcome, counts). Agent prose is **not** stored: it can contain code or secrets, and "source code never leaves the host" must stay true.                                                    |
| `POST /v1/connector/actions`                                                       | v1 does not implement `find`, so it is **not advertised** and rules keep `owner/name` places. Every unimplemented route answers the client's error JSON (`{error:'unsupported'}`) or 204/404 as its reader expects — never 500 and never a hang. |
| `GET /v1/connector/github/state`                                                   | The client's shape from §8 (it includes `accounts[]`) from stored links. `GET /github/users?q=` must match `GITHUB_LOGIN_PATTERN` **before** the login reaches a GitHub API path.                                                                |
| `POST /v1/connector/github/connect`                                                | Create a one-use trip, return `{authorizeUrl}` pointing at our OAuth start.                                                                                                                                                                      |
| `POST /v1/connector/github/connect/redeem`                                         | Finish the trip: exchange our code, store the identity link, return `{identity, install}`.                                                                                                                                                       |
| `DELETE /v1/connector/github/link`, `PUT /github/default-bot`, `GET /github/users` | Implemented against stored links; the client parses link/default-bot answers as `undefined`, so both answer **204**.                                                                                                                             |
| `PUT /v1/connector/bot-pages`                                                      | Not built in v1: answers 404 so the client stages nothing. Only relevant above 20 bots on one machine.                                                                                                                                           |
| Slack, Linear, access requests, shares, links, webhooks                            | Not in v1. Return the contract's `unknown`/`unsupported` shape so the client disables the affordance rather than erroring.                                                                                                                       |

**Feature negotiation.** The hello answer's `features[]` gates what the client sends: `triggers.own`, `triggers.github2`, `places`, `refs`, `botPages`, `wake`. v1 advertises **`triggers.own` only**. `refs` is withheld deliberately: the client writes ref-shaped places only when the hello lists both `refs` and `actions`, and it resolves them through `POST /v1/connector/actions` with verb `find` (`connector-cloud.ts:320-330`), which v1 does not implement. Without `refs` the client writes `owner/name`, which the matcher compares to the payload-derived name. `triggers.github2` is withheld too, so the UI does not offer `pr_closed`, `pr_ready` or `labeled`; `ci_failed` needs no feature.

---

## 7. Delivery queue

One table, `deliveries`, with the contract's semantics encoded as constraints rather than conventions:

- `(account_id, machine_id, conversation_key, seq)` unique; per-conversation FIFO by `seq`.
- State machine `queued → received → done | expired`; a row is eligible when `lease_until IS NULL OR lease_until < now()`.
- 30 s lease on handout (`leaseMs`), 30 s grace after `expiresAt` (`leasedExpiryGraceMs`), trigger TTL `min(graceMinutes, 24 h)`.
- **Head and release rule.** The poll head is the **lowest `seq` whose state is `queued`** in each conversation, chosen before the lease/expiry filter. A `received` row no longer blocks (that is the contract's release rule), but a leased-but-unreceived head does: its conversation hands out nothing until the head is received, done or expired. Ordering is therefore per conversation, never across conversations.
- **Release rule** (contract, `connector-delivery-acks.ts:47-56`): a conversation's next delivery is released by `received`, or by `done` on a delivery that was never `received`. Received-release is deliberate: the client's liveness depends on it. Triggers never send `received`, so a leased trigger is re-offered every 30 s until `done`; it must **not** appear in `unsettled`, which is only for rows that were `received` and never `done`, and only in the first poll after a hello (`delivery-messages.ts:287-290`). Listing a trigger as unsettled makes the restarted host answer `unknown` and the contract stops resending it.
- Idempotency: unique `(machine_id, dedupe_key)` where `dedupe_key` derives from **signed** source content, never from a request header. `INSERT … ON CONFLICT DO NOTHING RETURNING` makes a concurrent duplicate a no-op instead of a `23505`. A webhook redelivery, or a captured body replayed with a fresh delivery id, cannot create a second run.
- Capacity counts only open rows still inside the expiry grace. A full queue returns a distinct `full` outcome (with queued and byte counts) and is logged, so a producer can back off; duplicates return `duplicate`.
- A `PUT hello` that removes a rule expires that rule's queued deliveries in the same transaction, so a deleted automation cannot be woken by a stale match. Enqueue and the lease both enforce what the hello listed: a place-source conversation the machine did not list, and a trigger to a machine without the `trigger` feature, are refused. A row written around enqueue is settled `expired` with `{refused:'unsupported'}` and audited at lease, so it cannot block a sticky head.
- Poll leases under the host row lock and uses `LISTEN/NOTIFY` (`kairo_delivery`) to wake a held poll instead of a busy loop; the hold also re-checks at 1 s for revocation and new work. `last_poll_at` is written once per poll, not once per recheck. Held polls per machine are capped (one), and a shared listener connection is used rather than one per waiting request.
- **Console actions** ([ADR-0014](./adr/0014-console-actions-on-a-host.md)) are rows of kind `console_action` and source `console`, handed only to a machine whose hello lists the feature of the action's group: `console.bots`, or `console.pulls` for pull requests and issues. A message to a bot, its settings, an answer and a pause wait up to 24 hours, everything else 5 minutes. What the person wrote is encrypted in the row and removed when it settles. What the host reads back, such as an automation's instructions or how a pull request stands, passes through memory only.
- **Open chats** go to a page as they happen, for a host whose hello lists `console.chats`. The page's stream queues a `chat.open`, and the host posts the chat and its changes to `POST /v1/connector/chat`. The cloud passes them on from memory and stores none. When a post goes missing, the cloud asks for the whole chat again.
- **Withheld rows are released.** If the 8 MiB response cap stops the batch (or a payload cannot be parsed), the poll immediately clears the lease on rows it did not return (`lease_until = NULL` only while still `queued`) instead of withholding them for 30 s. An unparseable row is settled `expired` with result `{refused:'unsupported'}` and audited.
- Ack of `done` releases the conversation's next row in the same transaction.

Payloads and limits are the contract's, not this document's: `ConnectorPollResponseSchema` requires `v:1`, `serverNow` stamped as the answer is written, `holdMs` in `[0, 70 000)`, at most 20 deliveries (`connector-limits.ts:9-15`); a trigger carries `deliveryId`, `seq`, `expiresAt`, `conversation`, `automationId`, `triggerId`, `botId`, and `event.{key,actorId,occurredAt}`.

Ordering guarantee stated precisely: **per conversation, at most one unsettled delivery** (`connector-delivery-acks.ts:47-56`). The client does not carry `seq` in its receipts, so it relies on the cloud handing out only that one; the cloud must not fall through to a later `seq` while an earlier one is merely leased.

**Known limitation — stale hello.** Hellos carry no client instance or counter, so a retired process's late hello can replace the current process's snapshot, reset `events_seq` and invalidate its poll, producing a `409`/re-hello cycle. The service accepts this for v1: `replaceHello` bumps `hello_rev` exactly once per accepted hello, and there is no fencing field in the contract to reject the older snapshot without inventing one.

Failure behaviour: a delivery that is never `done` is re-leased (triggers are `done`-only on the client). Expired rows are retained 7 days for audit, then pruned by a maintenance job. A poll never holds a pooled connection or a transaction while it waits: it leases rows, commits, then waits on `NOTIFY`, so a webhook burst cannot starve the polls.

---

## 8. GitHub integration

**Identity, installation scope and permissions.** A Studio Saelix-owned GitHub App, **installed only on the owner's account** ("Only on this account" at registration), with user authorization enabled. Permissions are the minimum the v1 mapping needs: metadata read, pull requests read, checks read. `contents: read` and `actions: read` are **not** requested — automations read repositories with the owner's local `gh`, and `workflow_run` is deferred. The bot never posts as the App in v1, so no write permission is requested. Exact sheet: `cloud/docs/kc-001/github-app-requirements.md`.

**Installation binding.** An installation belongs to the account only because an owner-started trip proved it: `/oauth/github/callback` is a no-op for a stranger, and the installation list is read from `GET /user/installations` with that trip's user token. `installation_id` or `setup_action` arriving on the query string is never trusted. `installation` and `installation_repositories` webhooks update suspended/removed state for known installations only.

**Connect trip.** The client posts `{v:1, loopbackPort, loopbackNonce}` to `/v1/connector/github/connect` and gets `{authorizeUrl}` (`connect-messages.ts:31-44`). Our start page binds a one-use trip to `(sub, mid)` for 10 minutes, carries an OAuth `state` and PKCE challenge, and is cookie-bound, so a pasted or historical URL cannot attach someone else's GitHub identity. GitHub returns to `/oauth/github/callback`; the code is exchanged there, installations are confirmed with `GET /user/installations`, and the result is held as a **pending** link for the trip (`github_pending_links`, 10-minute TTL), with the stored user/refresh tokens discarded immediately (numeric id, login and installation ids are what the service keeps). The link becomes real only when the client redeems, so an abandoned trip leaves no link behind. The browser is then sent to exactly `http://127.0.0.1:<loopbackPort>/connector/done?r=<43-char base64url>&n=<loopbackNonce>` — the client rejects any other shape (`connector-connect.ts:168-189`). The client then posts `{v:1, result}` to `/connect/redeem`, **without** a nonce, and expects `{identity:{userId,name,handle,email?}, install:'installed'|'needs_admin'|'requested'|'none'}` (`connect-messages.ts:56-75`). When the start request carries `addAccess` (an object, `{workspace?}`, not a boolean — `connect-messages.ts:39`), the trip must still open GitHub's install page, and the redeem answer reflects `install`.

**State shape the client parses.** `GET /github/state` must satisfy `ConnectorGitHubState` from `src/shared/connector-bot-github-contract.ts` — the **client's** schema, which is a superset of `cloud/packages/connector-contract/src/github-messages.ts`: `{installUrl, account:{userId,login}|null, accounts:[{userId,login,installations[],defaultBotId}], installations:[{installationId,accountLogin,repositories:[{fullName}]|null}], defaultBotId}`. The contract file lacks `accounts`; the client reads it entry by entry and treats an absent list as one link.

**Matcher identity (breaks the acceptance scenario if wrong).** `matchesTrigger` refuses `event.actorId === bot.botUserId` and requires `actorId === ownerUserId` for `fromOwner` (`trigger-messages.ts:206-231`). One redeem returns one user, so `botUserId` must be the **App's own bot account** (`<app-slug>[bot]`, obtained once from `GET /users/<app-slug>[bot]`), never the linked owner — otherwise every owner-opened PR fails the self-trigger check before `fromOwner` is evaluated. `ownerUserId` is the linked user's numeric id, and the webhook sets `fromOwner:true` exactly when `sender.id === ownerUserId`.

**Webhook ingest.** `POST /webhooks/github`:

1. Read the raw body; verify `X-Hub-Signature-256` (HMAC-SHA256, constant-time) before parsing. Reject over 5 MB.
2. Reject an unknown or suspended installation **before any write**: those rejections increment aggregate counters only, never a row. Rejections for a known installation may be audited.
3. Compute the idempotency key from **signed content** (`<object>.id:<action>:<head sha or review id>`), not from the unsigned `X-GitHub-Delivery` header, so a captured body replayed under a fresh GUID cannot create a second run. The header is kept for audit only.
4. Normalize to `ConnectorSourceEvent` per the mapping table in `github-app-requirements.md` (`pr_opened`, `pr_pushed`, `pr_merged`, `pr_closed`, `pr_ready`, `review`, `review_comment`, `ci_failed`, `labeled`).
5. Apply the actor filter: drop an event whose actor is neither the owner nor a member listed for that installation in the bot's `sharedAppWorkspaces`, unless the rule names `from` explicitly. Catch-all rules must not let a stranger start an owner-authority run.
6. Match against the account's stored rules with the shared `matchesTrigger`, including `TriggerBot{botUserId, ownerUserId}` from the account's GitHub link.
7. Enqueue one `trigger` delivery per matched rule for the host that listed it, with `expiresAt = now + min(graceMinutes, 24h)`.

Ordering: persist, then answer 2xx. If enqueue fails, answer 503 so GitHub retries.

**Acceptance scenario.** PR opened → `pr_opened` → rule `{source:'github', event:'pr_opened', in:['owner/name'], fromOwner:true}` (name-shaped, because v1 withholds `refs`) → delivery to the host → existing automation → existing bot → local agent → result in the bot's chat. Duplicate protection: signed-content key with a unique index, then the client's own `event.key` run ledger. A compromised service can still inject a delivery for a stored rule id — that is an accepted residual risk, not a guarantee.

---

## 9. Security model

Trust boundaries: browser ↔ auth; desktop ↔ connector (TLS + bearer JWT); GitHub ↔ webhook (HMAC); service ↔ Postgres (private network); service ↔ GitHub API (OAuth client secret and an unauthenticated public bot lookup; no App JWT or installation token exists in v1).

Controls required in v1:

- **Tokens**: ES256, short-lived, `iss`/`aud`/`purpose` checked, algorithm pinned, `jti` for revocation, key rotation with an overlapping JWKS `kid` and an explicit `not-after` for retired keys (a revoked key is never served again, even from a stale cache).
- **Revocation**: account disable, sign-out and unlink revoke session families and machines; connector requests join account and machine state; a held poll re-checks before handing out work.
- **Session storage**: refresh tokens hashed; access tokens never logged; request bodies never logged (they carry refresh and claim tokens); `Authorization` headers redacted.
- **Webhook**: HMAC verify before parse, signed-content dedupe, size cap, schema parse, unknown installation rejected before any write; no user-controlled URL is fetched (no SSRF surface in v1).
- **Isolation**: every query keyed by `(account_id, machine_id)` from the token, with a TOFU host-key binding so a token cannot be minted for someone else's machine. Integration tests must prove host A cannot poll, ack or re-hello host B.
- **Rate limits and quotas**: per-token poll/mint, per-account and per-IP auth backoff (the IP bucket only means anything behind a trusted proxy, so `TRUSTED_PROXY_HOPS` is set to 1 in the deployment), a bounded scrypt queue with a timeout, machines per account, queued deliveries per machine and total storage caps; `Retry-After` honoured.
- **Request bodies**: an unauthenticated route has a hard body cap (64 KiB JSON, 8 KiB form) enforced before parsing, and answers 413. Without it a single 64 MB POST is a memory-exhaustion lever on a 4 GB host.
- **Prompt-injection exposure**: event text is attacker-controlled by definition. The service truncates to the contract's 4096 chars, strips control/bidi characters from `text`, `actor`, `place`, `url`, and restricts `url` to `https://github.com/`. The client fences it; the fence is a mitigation, not a boundary.
- **Audit**: append-only `audit_events` (runtime role has `INSERT` only and no path to delete, not even through a helper function) for sign-in, token mint, link/unlink, hello, delivery outcome and webhook reject; readable by the owner, retained 90 days by an owner-run maintenance one-shot.
- **Secrets**: env/`docker secret` only; no secret in the repo, in logs, or in the database in plaintext. TOTP secrets are encrypted at rest with `TOKEN_ENCRYPTION_KEY`. GitHub user tokens are not retained at all; the age key for backups is kept off the VM, with 30 daily snapshots plus the last of each month for a year.
- **Database roles**: the app runs without DDL; migrations run as a separate one-shot owner role; backups run as a read-only `kairo_backup` role that can `SELECT` audit rows but never write.
- **Failure closed**: no route works without a valid token except `/healthz`, `/readyz`, `/.well-known/jwks.json`, the OAuth endpoints and the webhook (which verifies HMAC).

Residual risks accepted for v1 and documented: deliveries are unsigned, so a compromised service can inject a `trigger` for a stored rule and the owner's host will act with the owner's `gh` authority; the host trusts the cloud's `fromOwner`; owner-authority automation runs on untrusted PR text (mitigated by fence and permission mode, not prevented); single-account tenancy means a compromise is total.

---

## 10. Deployment

Target: one ARM64 Ubuntu VM (OCI), Docker Compose, Sencho-managed lifecycle.

```
caddy        :443 → kairo-cloud:8080        TLS, HSTS, body limits
kairo-cloud  :8080  (internal only)         app; a one-shot migrate job runs first
postgres     :5432  (internal only)         volume pgdata
backup        cron sidecar                  pg_dump as kairo_backup → age-encrypted → off-host bucket
```

Minimum resources: 2 vCPU / 4 GB RAM / 40 GB disk for the service + Postgres; the app is expected to idle under 150 MB and serve tens of requests per second — both are **estimates to measure at P1**, not measurements. ARM64 verification is a build-time gate (`docker buildx build --platform linux/arm64` plus a smoke run), not an assumption.

Operational requirements: `/healthz` (process), `/readyz` (DB + migration version + core tables, reason logged server-side), structured JSON logs with request ids and no bodies, graceful shutdown that wakes held polls and exits 0 within `SHUTDOWN_TIMEOUT_MS` (75 s default, above the 70 s maximum hold), a daily retention sweep in the app (expired codes/tokens/nonces/pending links, 30-day webhook dedupe rows) with an owner-run one-shot for 90-day audit pruning, migrations **only** as an explicit one-shot command (`kairo-cloud migrate`) that Compose runs before the app — never on boot — backup/restore rehearsal as a read-only `kairo_backup` role, upgrade = pull or build the image + migrate + restart with the previous image kept for rollback. One migration set means a bad auth migration takes delivery down with it; accepted on a single VM and stated rather than hidden.

Reverse proxy: Caddy terminates TLS with one explicit trusted hop (`TRUSTED_PROXY_HOPS=1`); the app reads the entry one hop from the right (the value Caddy appended), never the caller-supplied leftmost value, and uses `0` when reached directly. Caddy access logs hold trip ids, OAuth codes and IPs, so they get a short retention (14 days) and are excluded from backups.

Ingress: HTTPS only, one hostname (`kairo.saelix.com`, **approved by the owner on 2026-11-30 as the endpoint baked into client builds**), HSTS, no directory listing, webhook path rate-limited but not authenticated by cookie. Approving the host is not approving exposure: no DNS change, certificate or public listener happens until the owner authorizes the deployment.

---

## 11. Client-side change (minimum divergence)

The single policy seam changes, nothing else in the protocol path:

- Add `src/shared/kairo-cloud-policy.ts` with `KAIRO_CLOUD_CONFIGURED` (build-time, true for Kairo releases) and endpoint resolution: `KAIRO_CLOUD_API_URL`, `KAIRO_CLOUD_CONNECTOR_URL` (https only). **Packaged builds do not honour the environment override** — the endpoint is compiled in; a self-hoster who wants another endpoint builds with `KAIRO_CLOUD_API_URL` set at build time. An environment variable that can redirect a packaged app's sign-in is a credential-phishing lever, and the reviewer was right to reject it.
- `getOrcaCloudAuthConfig()` consults the Kairo policy. `ORCA_HOSTED_CLOUD_CONFIGURED` stays `false` and keeps gating exactly its current readers: artifacts (`artifact-cloud-request.ts:45`), skills (`skill-cloud-auth.ts:22`, `skill-cloud-request.ts:20`, `skill-cloud-direct-upload.ts:57`), relay (`relay-host-install.ts:39`), push (`push-gateway-origin.ts:5`) and team policy (`initialize-team-capabilities.ts:11`). Telemetry, diagnostics, feedback and the updater do **not** read that constant — they have their own compile-time flags — so the "flipping it would turn telemetry on" claim in earlier drafts was wrong.
- Two callers of `getOrcaCloudAuthConfig()` become reachable once the gate opens and must answer the client's error JSON rather than 500: org-member reads (`profile-cloud-org-members-service.ts:118`) and profile creation (`profile-cloud-service.ts:224-228`).
- `resolveConnectorOrigin()` must read `KAIRO_CLOUD_CONNECTOR_URL`; today it reads only `ORCA_CONNECTOR_URL` (`connector-origin.ts:7-8`), so a packaged build would otherwise stay on `https://connector.orca.dev`.
- `isOrcaCloudSignInPage()` still accepts only `https://login.onorca.dev/` (`orca-account-server-sign-in.ts:65`). Phone/paired-host sign-in will refuse our origin until that list includes it; desktop PKCE does not use the check.
- No change to the OAuth flow, the connector client, the delivery protocol, the automation engine, or the Add Apps UI.
- `GITHUB_BOT_MENTION` stays a constant in v1 (`@kairo-bots` is a copy change, not a protocol change) — the App's handle is a display detail we set at registration.

This keeps the fork's divergence to a policy file plus three call sites for C3 (not the two earlier drafts claimed), and keeps `ORCA_HOSTED_CLOUD_CONFIGURED=false` meaning "no Orca-operated service".

---

## 12. Repository placement

v1 lives in `cloud/apps/kairo-cloud` inside the Kairo repo, importing `@orca-cloud/connector-contract` as a workspace dependency. Reasons: the contract is here; drift becomes a compile error; one PR reviews protocol and consumer together; no new repo (owner gate) and no package publishing.

Cost: `cloud/` is upstream-owned, so new files are additive and touched upstream files stay untouched — rebase friction stays near zero because upstream edits `cloud/apps/*` per service and never `cloud/apps/kairo-cloud`.

Exit path (recorded, not executed): when the service stabilises or a second consumer appears, move it to `Studio-Saelix/kairo-cloud` and publish the contract as a versioned package. That move is a mechanical extraction because the service has no imports from `src/`.

---

## 13. Upstream synchronisation

- Contract: we import Kairo's `cloud/packages/connector-contract` at the fork point `a18a39dd45d`. Upstream is 11 files ahead in `cloud/` and 488 commits ahead overall. We pin the contract version in the service (`contract: 1` in hello) and re-run the contract fixtures before any upstream merge.
- Our server code never imports from `src/`, so a desktop rebase cannot break it.
- The client change is confined to one policy file plus three call sites, so an upstream merge of `profile-cloud-auth-config.ts` stays a small conflict.
- A monthly upstream sync task compares `cloud/packages/connector-contract` and `src/main/connector-cloud` and files drift.

---

## 14. Phases and acceptance mapping

Payloads are not invented here: every request and response body comes from `cloud/packages/connector-contract` (and the client's mirror under `src/shared/connectors/`), which is why the phases below cite schemas rather than prose. **Gates 1–3 block P2–P4**: no identity code before the identity decision, no GitHub work before the App registration decision, and no repository move without the placement decision; gates 4–5 block only deployment.

| Phase | Deliverable                                                                             | Acceptance criterion (§18)                              |
| ----- | --------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| P1    | Service skeleton, DB schema/migrations, health, config validation, Compose, ARM64 build | ARM64 Compose documented and tested                     |
| P2    | Identity: OAuth2+PKCE, sessions, connector-token mint, JWKS, account CLI                | Independent authentication works; endpoint configurable |
| P3    | Connector: hello/poll/acks/deliveries, isolation tests                                  | Authorized hosts connect; duplicates controlled         |
| P4    | GitHub App: connect trip, link state, webhook ingest, matcher                           | GitHub configurable; events authenticated and processed |
| P5    | Client seam (C3) + end-to-end fixture → live automation                                 | Existing automation invokes existing bot on the host    |
| P6    | Ops: backup/restore drill, restart/recovery test, docs                                  | Restart and recovery verified                           |
| P7    | Independent security + reliability review, remediation                                  | Reviewers verified; CI green where CI exists            |
| P8    | Live OCI deployment after owner approval                                                | Operational completion (not claimed before)             |

---

**CI note.** GitHub Actions is disabled for `Studio-Saelix/kairo` by owner decision (2026-11-30), so no pull request produces check runs. The evidence standard for every change is therefore a reproducible local run: `build`, `typecheck`, the full vitest suite against a throwaway `postgres:17-alpine`, `pnpm check:changed`, and an ARM64 QEMU smoke for deployment changes. "CI green" is never claimed; the limitation is recorded rather than hidden.

## 15. Owner decisions required

1. **Repo placement**: approve development in `cloud/apps/kairo-cloud` for v1, with `Studio-Saelix/kairo-cloud` deferred (recommended), or require the separate repo now.
2. **Identity**: approve the bespoke OAuth2 service (recommended for contract fit) or mandate an external IdP behind an adapter.
3. **GitHub App**: org-owned under Studio-Saelix (recommended, so an owner departure does not take the integration with it) or personal; registration restricted to _Only on this account_; the webhook/redirect host is the approved `https://kairo.saelix.com`; confirm no write and no `contents`/`actions` permissions in v1.
4. **Repo visibility / hosting**: where the service's releases and deployment manifests live; who may read them.
5. **First live deployment**: OCI host, DNS change and public exposure are separate approvals.

---

## 16. ADR index

| ADR  | Decision                                                                            |
| ---- | ----------------------------------------------------------------------------------- |
| 0001 | Contract-preserving hybrid replacement; no new client protocol                      |
| 0002 | One deployable modular service, not three microservices                             |
| 0003 | TypeScript/Node 24 + Hono + PostgreSQL; no Redis/Kafka/ORM                          |
| 0004 | Bespoke OAuth2/PKCE identity service behind the existing endpoints                  |
| 0005 | GitHub App with least privilege; bots act as the owner via local `gh`               |
| 0006 | Postgres-backed delivery queue with per-conversation FIFO and idempotency keys      |
| 0007 | Service lives in `cloud/apps/kairo-cloud`; extraction deferred                      |
| 0008 | Relay deferred; upstream relay reusable with our issuer when needed                 |
| 0009 | Client seam: Kairo cloud policy replaces the Orca hosted-cloud constant             |
| 0010 | Deferred surfaces (Slack, Linear, shares, bot pages, wake) with fail-soft behaviour |
