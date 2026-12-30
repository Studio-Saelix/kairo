# KC-A10 — Running Kairo's own relay

Scope: read-only survey at `eacc4ba6fb4`; `[U]` marks an inference. No deployment was attempted.

## Verdict

**Conditional yes, for one combined relay behind Caddy on the existing Kairo Cloud VM.** The
identity service already has ES256, P-256, and a rotatable JWKS, so the relay token is a new route,
not a new signer. The relay's `combined` role is supported and needs no Cloudflare or Cloud Run
component (`cloud/apps/relay/src/config.ts:47`, `relay-server.ts:841,1617`).

Four things block it: no relay-token mint, no `relay.use` flag, a hard-disabled desktop installer,
and an ingress that cannot front this server. Estimated work is 3–5 days `[U]`.

## 1. What the server requires

`EnvSchema` is `cloud/apps/relay/src/config.ts:39-176`. These have **no default**:

| Variable                            | Constraint                                                  | Kairo source                                                                      | Status                |
| ----------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------- | --------------------- |
| `ORCA_RELAY_PUBLIC_URL`             | HTTPS origin, loopback HTTP only in dev (`:41`, `:276-284`) | Relay hostname                                                                    | Configurable          |
| `ORCA_RELAY_CELL_URL`               | Same; the cell origin clients dial (`:42`)                  | Same origin as public for `combined`                                              | Configurable          |
| `ORCA_RELAY_AUTH_ISSUER`            | Origin (`:43`)                                              | `PUBLIC_BASE_URL` (`cloud/apps/kairo-cloud/src/identity/identity-service.ts:216`) | Satisfied             |
| `ORCA_RELAY_JWKS_URL`               | URL (`:45`)                                                 | `<identity>/.well-known/jwks.json` (`identity-service.ts:943`)                    | Satisfied             |
| `ORCA_RELAY_ASSIGNMENT_SIGNING_KEY` | ≥32 chars (`:46`)                                           | New random secret; HS256 lease key (`relay-server.ts:467-481`)                    | Satisfied, new secret |
| `ORCA_RELAY_ADMIN_AUDIENCE`         | URL (`:68`)                                                 | Any URL; only admin verifier reads it                                             | Placeholder           |
| `ORCA_RELAY_DEPLOY_SERVICE_ACCOUNT` | Email (`:69`)                                               | Must be a Google identity (`admin-token-verifier.ts:65-71`)                       | **Not satisfiable**   |

`ORCA_RELAY_AUTH_AUDIENCE` is fixed to the literal `orca-relay` (`:44`), so our token must use
that audience, not a URL.

Everything else has a default: `PORT=8080`, `ORCA_RELAY_ROLE=combined`,
`ORCA_RELAY_CELL_ID=combined`, `ORCA_RELAY_REGION=us-central1` (only two regions exist,
`packages/relay-contract/src/relay-regions.ts:3-7`), capacity 900, public assignments on, and
admin JWKS defaulting to Google (`config.ts:87`). `DATABASE_URL` is optional; absent, it opens
SQLite at `ORCA_RELAY_DATA_DIR` (`config.ts:174-175`, `database/database.ts:1529-1571`). Production
uses PostgreSQL; SQLite is documented for tests and local development (`cloud/README.md:55`).

Conditional: a `director` needs a non-empty `ORCA_RELAY_CELLS_JSON` (`config.ts:350-351`); a `cell`
needs `ORCA_RELAY_DIRECTOR_URL` and heartbeats, but the heartbeat client mints its token from the
GCP metadata server (`cell/cell-heartbeat-client.ts:29-33`,
`authentication/google-metadata-identity-token.ts:1-20`). **Split director/cell on a non-GCP VM is
therefore a code change**, not configuration.

GCP/Cloud Run assumptions:

| Assumption                                                                         | Where                                                                | Effect for Kairo                                       |
| ---------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------ |
| Admin identity is Google OIDC (`iss=accounts.google.com`, RS256, `email_verified`) | `authentication/admin-token-verifier.ts:57-75`                       | `/v1/admin/*` unusable; data plane unaffected          |
| Cell heartbeat uses GCP metadata identity                                          | `cell-heartbeat-client.ts:33`, `google-metadata-identity-token.ts:1` | Blocks split cells; `combined` never starts it (`:33`) |
| Admission takes the penultimate `X-Forwarded-For` hop, assuming Google Front End   | `relay-server.ts:111-119`                                            | Wrong behind one proxy; see §3                         |
| `K_SERVICE` triggers Cloud Run zone/TCP labels                                     | `index.ts:86-90`                                                     | Cosmetic only                                          |
| Edge is Cloudflare Durable Objects + Hyperdrive                                    | `relay-edge/wrangler.jsonc:12-30`, `relay-edge/src/env.ts:2-10`      | Edge path cannot run on a VM                           |
| Public CI builds `linux/amd64` only                                                | prior assessment `kc-a5-security-infrastructure.md:157-162`          | ARM image build unverified                             |

Placeholders boot: `createRemoteJWKSet` is lazy, so only an admin request touches Google.

## 2. Token contract

`createRelayTokenVerifier` (`authentication/relay-token-verifier.ts:6-31`) checks:

| Check           | Value                                                                                      |
| --------------- | ------------------------------------------------------------------------------------------ |
| Algorithm       | `ES256` only                                                                               |
| Issuer          | `ORCA_RELAY_AUTH_ISSUER`                                                                   |
| Audience        | `orca-relay`                                                                               |
| Required claims | `sub`, `prof`, `relayHostId` (16 base64url chars), `purpose="host-control"`, numeric `exp` |
| Optional claim  | `org` (if present, non-empty)                                                              |

Our mint must emit exactly that. With the existing signer:

- `issuer = config.publicBaseUrl`
- `audience = "orca-relay"`, `purpose = "host-control"`
- `subject = account.id`, `extraClaims = { prof: account.id, org: "kairo", relayHostId }`
- `expiresInSeconds = 300`
- Validate `hostPublicKeyB64` is 32 bytes and `relayHostId == base64url(sha256(key)).slice(0,16)`.
  The cell independently enforces this binding at `connections/host-session-registry.ts:1564-1567`,
  so a mint that skips it produces tokens that cannot connect.

The desktop sends `{relayHostId, hostPublicKeyB64}` and expects `{relayToken, expiresAt}` with
`expiresAt` in epoch milliseconds (`director/relay-http-client.ts:23-33,173-200`). `signJwt`
already returns milliseconds (`auth/signing-keys.ts:121-152`).

**Lifetime:** the contract names 5 minutes (`packages/relay-contract/src/protocol-limits.ts:16`,
currently unused). No verifier enforces a maximum. The desktop renews about 90 s before expiry with
±10% jitter (`session-lifecycle/relay-renewal-jitter.ts:4-14`), so five minutes is the expected
value `[U]`.

**`relay.use`:** required in the **desktop client**, not the server. `relay-auth-context.ts:38`
maps the session flag to `relayEntitled`, and `relay-auth-coordinator.ts:187-193` refuses to start
the broker with `not_entitled` when false. The relay itself only sees the minted JWT.

## 3. Topology on one small ARM VM

| Shape                                   | Works today?             | Reason                                                                                                                                  |
| --------------------------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| One process, `ORCA_RELAY_ROLE=combined` | **Yes**                  | Director routes answer when `role !== 'cell'`; cell routes when `role !== 'director'` (`app.ts:424-425`, `relay-server.ts:677-764,841`) |
| Two containers, director + cell         | **No, without code**     | Cell heartbeat needs GCP metadata (`cell-heartbeat-client.ts:33`); director requires live cells (`relay-server.ts:165`)                 |
| Relay edge (Cloudflare)                 | **No**                   | Durable Objects + Hyperdrive (`wrangler.jsonc:12-30`)                                                                                   |
| `relay-ingress` in front                | **No**                   | It only fronts the edge Worker                                                                                                          |
| Caddy / nginx in front                  | **Yes**, with an XFF fix | Plain HTTP upstream, WebSocket upgrade                                                                                                  |

`relay-ingress` is not a general TLS terminator. It requires an **HTTPS** upstream, a ≥32-character
secret shared with the edge, and certificate/key files; it routes only `/health` and `/v1/*`, strips
every `X-Forwarded-*` header, and adds a signed `x-orca-ingress` claim
(`relay-ingress/src/proxy.ts:1-5,28-31,45-53`, `relay-ingress/src/index.ts:22-31`). Only
`relay-edge` reads that header (`relay-edge/src/ingress.ts:1-35`), and the plain relay fails the
HTTPS-upstream check (`index.ts:28`).

Caddy needs a hostname/certificate, `reverse_proxy relay:8080`, and WebSocket upgrade; no shared
secret.

**The single-proxy break.** `admissionSource` treats the **penultimate** `X-Forwarded-For` entry as
the client because Google Front End appends two hops (`relay-server.ts:111-119`). Behind one Caddy:

- An honest client yields one hop, so the function falls back to `socket.remoteAddress` — Caddy's
  address. Every client shares one pre-auth bucket, capped at 30 attempts/minute
  (`packages/relay-contract/src/admission-budgets.ts:5`; use at `relay-server.ts:672`).
- If Caddy appends to a caller-supplied `X-Forwarded-For`, a client can send a forged first value
  and the relay picks it as "penultimate", rotating a fresh bucket per attempt and defeating the
  per-source limit.

Fix on both sides: Caddy **overwrites** `X-Forwarded-For` with the remote host, and
`admissionSource` takes the last hop or a configurable trusted-hop count, as the push service
already does (`kc-a5-security-infrastructure.md:175-181`).

Same-origin option: Caddy can split paths on the identity hostname (`/v1/assign`, `/v1/regions`,
`/v1/connect/*`, `/v1/host/*`, `/health`, `/ready` → relay; `/v1/desktop/auth/*` → identity). Then
`relayDirectorUrl` stays the identity origin (`profile-cloud-auth-config.ts:61`) and no client
config changes. Identity cookies are also sent to relay handlers. A separate `relay.<host>` is
cleaner but needs a Kairo relay-URL override; today `ORCA_RELAY_URL` is read only in the Orca-hosted
branch (`profile-cloud-auth-config.ts:49-65` vs `:120-126`).

## 4. Client expectations

Desktop flow:

| Step          | Request                                                                                  | Credential                                                                                                                                       |
| ------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Mint          | `POST <auth>/v1/desktop/auth/relay-token`, body `{relayHostId, hostPublicKeyB64}`        | Cloud session bearer (`relay-http-client.ts:173-200`)                                                                                            |
| Assign        | `POST <relayDirectorUrl>/v1/assign`, body `v:1, relayHostId, reconnect, preferredRegion` | Relay JWT (`relay-http-client.ts:245-260`)                                                                                                       |
| Host control  | `wss://<cellUrl>/v1/host/control`                                                        | `Authorization: Bearer <relayJwt>` (`control-channel/relay-control-url.ts:1-20`, `relay-server.ts:845-849`)                                      |
| Phone connect | `wss://<directorOrCell>/v1/connect/<relayHostId>`                                        | Invite or resume token in the first `relay-auth` frame (`relay-server.ts:677-770`, `mobile/src/transport/relay/mobile-relay-connect-url.ts:1-7`) |

Mobile pairing expects **no certificate or pinning UI**. The QR is
`orca://pair?code=<base64url JSON>` (`src/shared/remote-runtime/pairing/pairing.ts:8-20`). The
offer's `relay` block is `{v, directorUrl, cellUrl, assignmentEpoch, relayHostId, inviteToken,
inviteExpiresAt, e2eeFraming:2}`, with canonical HTTPS origins and a 10-minute invite ceiling
(`mobile-relay-pairing-offer.ts:24,45-58`). The 32-byte E2EE key in the offer is the trust anchor;
`relayHostId` derives from it. Pairing then exchanges the invite for a device credential and a
30-day resume token (`protocol-limits.ts:17-19`).

No mobile build config is required: the QR carries the relay URLs. Its only dependency is
HTTPS/WSS reachability.

What crosses the relay:

| The relay sees                                                                                         | The relay cannot see                                                   |
| ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| Account id, profile id, org, relay host id (`sub`, `prof`, `org`, `relayHostId`)                       | Terminal output, prompts, files, chat, credentials entered in sessions |
| Pairing graph: host, phone device ids, invite/resume tokens in flight (hashes at rest), timestamps     | Plaintext of any spliced frame                                         |
| Source addresses, byte counts, frame sizes/timing, close codes                                         | E2EE private keys                                                      |
| The plaintext E2EE hello/ready public keys and nonces (`mobile-e2ee-v2-physical-channel.ts:73,98-141`) | Content of E2EE v2 frames                                              |

The payload is sealed with NaCl (`e2ee-crypto.ts:1-50`) or E2EE v2
(`mobile-e2ee-v2-framing.ts:1-65`) before splicing; the relay forwards opaque bytes
(`connections/splice-forwarder.ts:1-60`). It is trusted for **authorization and routing**, not
confidentiality: it can deny service, move a host, or log metadata, but not read a session.

## 5. Missing pieces

| Missing                | Side           | Where                                                             | Change                                                                                              |
| ---------------------- | -------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Relay-token mint       | Cloud          | `cloud/apps/kairo-cloud/src/identity/identity-service.ts`         | Add `POST /v1/desktop/auth/relay-token`; validate host key/id; entitlement check; sign claims in §2 |
| `relay.use` capability | Cloud          | `identity-service.ts:181-186`                                     | Add flag to `sessionFlags` (only when rollout is intended)                                          |
| Desktop gate           | Desktop        | `src/main/runtime/mobile-cloud-relay/relay-host-install.ts:39-47` | Replace `ORCA_HOSTED_CLOUD_CONFIGURED` with `KAIRO_CLOUD_CONFIGURED`, or both                       |
| Relay URL override     | Desktop        | `profile-cloud-auth-config.ts:49-65`                              | Only if relay is not on the identity origin                                                         |
| Admin verification     | Relay          | `authentication/admin-token-verifier.ts`                          | Optional; otherwise admin routes stay 401                                                           |
| Proxy hop handling     | Relay + deploy | `relay-server.ts:111-119`                                         | Last-hop/configurable trust; Caddy overwrite header                                                 |
| Deployment             | Ops            | —                                                                 | No relay Compose/runbook exists; only a Dockerfile                                                  |
| ARM image proof        | CI             | `.github` workflow                                                | Build/scan `linux/arm64`, not only amd64                                                            |

## 6. Minimal deployment, risks, alternative

| Piece              | Image                         | Published          | Volume                               |
| ------------------ | ----------------------------- | ------------------ | ------------------------------------ |
| Caddy              | official                      | 80/443             | cert/data                            |
| Relay (`combined`) | `cloud/apps/relay/Dockerfile` | No (internal 8080) | `ORCA_RELAY_DATA_DIR` only if SQLite |
| PostgreSQL 17      | official                      | No                 | `pgdata`                             |

Secrets: assignment signing key (new, ≥32 chars), database password, TLS material via Caddy, and the
existing identity signing key. Set `ORCA_RELAY_AUTH_ISSUER=PUBLIC_BASE_URL`,
`ORCA_RELAY_JWKS_URL=<identity>/.well-known/jwks.json`, `ORCA_RELAY_AUTH_AUDIENCE=orca-relay`,
role `combined`, and placeholder admin values. Keep NTP enabled: token, invite, and host-proof
windows all depend on it.

Risks, ranked:

1. **Single point of failure.** One process and one database; a restart drops every WebSocket.
   Clients reconnect, but the outage is total.
2. **Admin plane unusable.** No drain/move/evacuation endpoints with Kairo tokens. A combined cell
   can be restarted instead; split cells would need the verifier patched anyway.
3. **Proxy admission bug.** Until fixed, either one shared rate bucket or a spoofable one.
4. **Metadata exposure.** The relay learns who pairs with whom and when. Pairing is E2EE, but this
   is a new privacy surface needing a retention/logging policy. Relay errors and host ids are
   redacted/digested (`observability/relay-error-redaction.ts:1-3`,
   `observability/relay-host-log-digest.ts:3-6`).
5. **Backups.** The relay DB holds assignments and hashed credentials. The Kairo Cloud backup dumps
   only its own database (`cloud/docs/deployment.md:296-315`), so relay needs its own dump.
6. **ARM image.** The pinned Node digest has not been proven multi-arch in CI
   (`kc-a5-security-infrastructure.md:157-162`).
7. **Entitlement.** A global `relay.use` gives every account relay access; the server has only
   per-cell admission caps (`admission-budgets.ts:1-10`).

If the goal is only skill sharing, **do not deploy relay**. The smallest alternative already ships:
explicit LAN/local-only pairing, including Tailscale reachability
(`src/main/runtime/rpc/server/runtime-rpc-mobile-pairing.ts:133-190`). If mobile reach is wanted
later, the four changes in §5 are the prerequisites; the relay server is reusable unchanged.
