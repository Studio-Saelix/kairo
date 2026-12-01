# KC-A5R Security and infrastructure assessment

Base: worktree at `origin/main` `a18a39dd45d`. Read-only. `[U]` = inferred and not verified in code. No secret values were found or reproduced.

## 1. Trust boundaries

| Hop | What authenticates it today |
|---|---|
| Renderer ↔ main | Windows run with `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false` (`src/main/window/createMainWindow.ts:165`, `src/main/window/security/main-window-webview-security.ts:288-290`). IPC is trusted because only Kairo's preload can reach it, and guest/webview frames are filtered by sender checks (`src/main/window/runtime-window-lifecycle.ts`). No per-message auth. |
| Main ↔ daemon | A local socket plus a random per-start token (`randomUUID`, `src/main/daemon/server/daemon-server.ts:108`) written to `tokenPath` (`src/main/daemon/daemon-entry.ts:42`). Clients authenticate with it in `daemon-client-connections.ts`. Any process running as the same OS user can read the token. |
| Agent process → main (hooks) | Loopback HTTP with the `x-orca-agent-hook-token` header, compared using `!==` (`src/main/agent-hooks/server/server-lifecycle.ts:73`). The token reaches agents through the env (`ORCA_AGENT_HOOK_TOKEN`, `src/main/ipc/pty/host-env/spawn-env-keys.ts:13`). The compare is not constant-time, which is minor on loopback. |
| Agent → MCP/tool relay | Bot agents only get Kairo's relay address and a per-bot token. Real tool URLs and headers stay sealed on the host (`src/main/bots/bot-tool-credentials.ts:1-3`). |
| Main → cloud (auth, connector, webhooks) | TLS plus a bearer access token from the PKCE session (§3). Connector mints also carry an Ed25519 host proof (`src/main/connector-cloud/connector-host-key.ts:121-143`). The server that verifies the proof is **not in this repo** (`cloud/README.md`: "The hosted service is run by Orca and is not in this repository"). |
| Host/phone ↔ relay | An ES256 JWT (`purpose: host-control`) from a JWKS (`cloud/apps/relay/src/authentication/relay-token-verifier.ts:21-28`, `cloud/apps/relay-edge/src/jwt.ts:41-47`). Payload is end-to-end NaCl box/secretbox between paired devices (`src/shared/remote-runtime/e2ee/node/e2ee-crypto.ts`), so the relay is untrusted for content. |
| Host ↔ push gateway | An encrypted challenge to the host's X25519 key mints a 24 h session (`cloud/README.md` "Mobile push gateway", `cloud/apps/push/src/host-auth/host-challenge-store.ts:48`). |
| Agent CLIs → provider APIs | The provider's own credentials (Claude keychain or `.credentials.json`, Codex home) are selected per account through env (`CLAUDE_CONFIG_DIR`, `src/main/claude-accounts/profiles/routing/claude-account-usage-preparation.ts:24`). Kairo does not proxy them. |
| Main ↔ remote hosts | SSH with a known-hosts check (`src/main/ssh/host-keys/ssh-known-hosts.ts`). Paired runtimes use a device-key proof plus E2EE (`src/shared/remote-runtime/pairing/device-key-proof.ts`, `src/main/runtime/hosts/identity/host-challenge-envelope.ts`). |

## 2. Credential handling

| Credential | Storage | Encryption / key source | Readable by agent process? |
|---|---|---|---|
| Agent CLI credentials | The provider's own files and macOS Keychain (`src/main/claude-accounts/runtime-auth/keychain.ts:8-15`, profile homes in `claude-profile-paths.ts`). Kairo-owned stores live in the Kairo home (`src/main/credentials/credential-home-isolation.test.ts:15`). | The provider's own protection. Kairo stores use `safeStorage` (OS keychain) or, headless, orcad's AES-256-GCM with an HKDF host key (`src/main/orcad/credentials/orcad-secret-sealing.ts:13,23`). | **Yes.** Agents must read their own credentials, and they run as the same OS user. `ai-vault` holds session transcripts, not credentials. |
| Connector GitHub link | Cloud-side only. The desktop keeps installation state (`src/main/connector-cloud/connector-github-installations.ts`). | n/a locally | No token on the host `[U]`. |
| Connector host key | `<userData>/connector-host-key.json`, Ed25519 PKCS8, mode 0600, re-chmodded on read (`connector-host-key.ts:19,76-77,105-107`) | **Not sealed**: plaintext key protected only by file mode. | Yes (same UID). |
| Relay/push X25519 key | `<userData>` key file through `writeSecureJsonFile` (`src/main/runtime/rpc/server/pairing/e2ee-keypair.ts:76-83`) | **Not sealed**: base64 secret key, file mode only. | Yes (same UID). |
| Composio key | `~/.kairo/composio-api-key.enc` (`src/main/composio/composio-key-store.ts:4-9`) | `safeStorage`. **Falls back to plaintext with a console warning** when encryption is unavailable (`src/main/credentials/encrypted-api-key-file-store.ts:132-140`). | Yes via file plus keyring as the same user `[U]`. Never put in agent env. |
| Bot tool credentials | Per-bot folder, `writeSecureFile` (`bot-tool-credentials.ts:114`) | Each entry sealed whole and bound to bot folder and id. Unsealed secrets are refused (`refuseUnsealedSecrets`, `bot-tool-credential-envelope`). | The agent sees only the relay URL and its token. A same-UID process could still unseal through the keyring `[U]`. |
| Cloud session | Sealed JSON (`profile-cloud-session-store.ts:92-98`) | Requires sealing; otherwise it stays memory-only until restart (`:87,115`). | Same-UID keyring caveat `[U]`. |

## 3. Token and auth mechanisms

- **Desktop cloud session**: PKCE S256 with a 32-byte verifier, state and nonce, and a loopback redirect `http://127.0.0.1:<port>/auth/callback`. Stray callbacks with the wrong state are ignored (`src/main/orca-profiles/cloud-auth/profile-cloud-pkce.ts:31-35,88,107`). Endpoints are `/v1/desktop/auth/{authorize,session,refresh,capabilities}` (`profile-cloud-auth-config.ts:76-85`). The server sets `expiresAt`, and the desktop refreshes 60 s early (`profile-cloud-session-refresh.ts:27,38`). Refresh tokens rotate, and a replay guard avoids reusing a token whose earlier refresh got no answer (`profile-cloud-refresh-replay-guard.ts`). Lifetimes are server-defined and not visible here `[U]`.
- **Connector token mint**: Bearer session plus a host proof. The proof is Ed25519 over `orca-connector-host-proof/v1\nuserId\nmachineId\npubkey\nsignedAt\nnonce\nmint|reset` (`connector-host-key.ts:126-135`). The server refusals `host_proof_{required,invalid,stale,replayed}` imply a freshness window plus a nonce cache (`connector-token-mint.ts:53-56`). Clock skew is learned from the server (`:68`). The response carries `expiresAt` and an optional wake-socket token (`:36-44`).
- **Relay JWT**: ES256 only, with `aud` required, and `iss` required on the GCE relay. The **edge makes `iss` optional** (`relay-edge/src/jwt.ts:46`). Claims are `sub`, `prof`, `org?`, `relayHostId`, `purpose=host-control` and `exp`. JWKS fetches are cached stale-if-error. The issuer/minter is not in the repo.
- **Gaps a Kairo Cloud must fill**: (1) PKCE authorize/session/refresh with rotating refresh tokens and family revocation on reuse. (2) A connector-token route that verifies the Ed25519 proof: the signature, `|now−signedAt|` window, a nonce store for at least that window, and TOFU binding of pubkey→(user, machine), with `reset` allowed only right after a fresh sign-in (`connector-host-key.ts:20-21`). (3) An ES256 relay-token issuer plus a JWKS endpoint, with `iss` enforced everywhere. (4) The push challenge/session service. (5) The wake-socket token.

## 4. Replay, forgery, dedupe

| Path | Present | Absent / server-side work |
|---|---|---|
| Inbound webhooks | The cloud verifies sender signatures natively for `standard, github, sentry, linear, pagerduty, stripe`. Other senders are **key-only**, with the key in the URL path (`cloud/packages/connector-contract/src/webhook-names.ts:60-79`). Receipts include `duplicate`. Caps: 200 runs/h per hook, 300 per account (`:83-90`). Call records store `signatureValid` (`webhook-routes.ts:132`). | All of the verification is in the absent hosted service. Kairo Cloud must implement each adapter's HMAC plus its timestamp window, idempotency on the provider delivery id, and URL-key rotation (routes exist: `WebhookRotated`). |
| Host webhook runs | A durable host ledger writes the run id before start, so a replay reuses the same run (`src/main/webhooks/webhook-host-ledger.ts:95,225`, `webhook-call-runs.ts:298`). | none host-side |
| Connector deliveries | `deliveryId` with `received`/`done` acks, receipts per conversation, and reconcile-on-restart that never re-runs a delivery (`connector-delivery-acks.ts:132-180`). Stale deliveries are refused as `expired` (`connector-deliveries.ts:159`). | **No per-delivery signature.** Integrity rests on TLS plus the bearer token. The server needs delivery-id uniqueness and an ack state machine. |
| Agent sessions | Hook token plus a per-turn token-hash fence (`server-status-disposition.ts:94-109`). Relay/E2EE uses random nonces per frame. | Fine for local use. No cross-host replay protection is needed. |

## 5. Cryptography inventory

| Primitive | Where | Notes |
|---|---|---|
| Ed25519 (node:crypto) | Connector host proof (`connector-host-key.ts:101,135`), device key proof | Standard. Domain-separated context string. |
| X25519 + XSalsa20-Poly1305 (`tweetnacl` box/secretbox) | Pairing, mobile E2EE, push challenge (`e2ee-crypto.ts:2-51`, `host-challenge-store.ts:48`) | Standard library with random 24-byte nonces. |
| HKDF-SHA256 (`@noble/hashes`) | E2EE v2 key schedule, 96-byte expand (`paired-e2ee-v2-key-schedule.ts:22`) | Standard. |
| HKDF-SHA256 + AES-256-GCM | orcad headless sealing (`orcad-secret-sealing.ts:13,23,35`) | Standard. Key is host-bound, so it is only as strong as the master-key file (`kind: 'host-key'` warning). |
| Electron `safeStorage` | Every desktop sealed secret | OS keychain. On Linux it may degrade (basic text) `[U]`. |
| JWT ES256 (`jose`) | Relay and edge verification | `iss` is optional on the edge. |
| SHA-256 PKCE S256 | `profile-cloud-pkce.ts:35` | Standard. |
| TLS | All cloud hops. Relay ingress terminates TLS itself (`relay-ingress/src/index.ts:4`). | — |

Nothing is hand-rolled. The E2EE framing composes standard primitives (`mobile-e2ee-v2-framing.ts`).

## 6. ARM64 and build

- **Blocker:** `cloud-verify.yml:132,137` builds and smoke-tests cloud images with `--platform linux/amd64` only. There is no arm64 image CI.
- Base images are pinned to `node:24.22.2-alpine@sha256:8a32…` in `cloud/apps/{relay,push,relay-ingress}/Dockerfile:1`. Whether that digest is the multi-arch index or an amd64-only manifest is unverified `[U]`, so check it before deploying on ARM.
- `relay-edge` and `connector-wake` are Cloudflare Workers with Durable Objects (`wrangler.jsonc:12,19`). They cannot run on a VM without workerd or a rewrite.
- `relay-fence-broker` is Python (`requirements.txt`) and coupled to Terraform/GCP Compute. `admin-token-verifier.ts` and `google-metadata-identity-token.ts` assume Google OIDC.
- Cloud native deps: only `pg`, which is pure JS. No native blockers.
- Desktop: `node-pty` and `@parcel/watcher` are native and Electron 45 (`package.json:244,253,333`). CI already runs `ubuntu-24.04-arm` jobs (`pr.yml:163…`) and an arm64 server artifact (`orca-server-artifact.yml:51`). No blocker.

## 7. Persistence and runtime requirements

Must survive restart:
- **Server side:** relay assignments and leases, and JWKS (`jwks-persist.ts`).
- **Push:** queue and recipients, with 24 h retention (`push/src/delivery/durable-push-store.ts:13`).
- **Connector service:** delivery/ack state, webhook keys and call records, and the host-proof nonce window (absent service).
- **Desktop:** host key, X25519 key, sealed session, webhook ledger and reply outbox.

Volumes are **estimates** `[U]` for one host with about 10 bots:
- Webhook calls: at most the cap of 300/h per account, typically 50–500/day at 1–50 KB each, so up to about 25 MB/day.
- Connector deliveries: 100–1,000/day, each with 2 acks.
- Push events: 50–500/day, purged after 24 h.
- Relay: no durable payload, only per-connection state.

Postgres row growth is under 10k rows/day per host. Retention is 24 h for push. For webhook calls, a 30-day window is suggested `[U]`, since it is not stated in code.

## 8. Deployment constraints

- **Inbound:**
  - relay `:8080`, with `/health` and `/ready` (`relay/src/app.ts:388,397`)
  - push `:8080`, with `/health` and `/ready` (`push-server.ts:148,151`)
  - relay-ingress `:8443` for TLS plus `:8081` for health/stats bound to 127.0.0.1 (`relay-ingress/src/index.ts:4,45-47`)
  - WebSockets required
- **Outbound:** JWKS URL, APNs, FCM (service-account identity), Postgres, and the Google metadata server for admin auth.
- **Reverse proxy break:** relay admission takes the *penultimate* `x-forwarded-for` hop because it assumes Google Front End (`relay/src/relay-server.ts:111-119`). Behind one nginx/Caddy hop it falls back to the proxy IP, so all clients share one admission bucket. Push has a configurable hop count (`push/src/config.ts:35`). The edge and connector-wake trust `cf-connecting-ip`.
- **Migrations:** `cloud/packages/postgres-schema` (`apply-postgres-schema.ts`) with a leader lock (`cloud-database/src/cloud-leader-lock.ts`). There are no backup hooks in the repo.
- **2 vCPU / 4 GB ARM:** feasible for relay, push and Postgres `[U]`. Blockers are the amd64-only CI image, the Workers components, and GCP-only admin/fence auth.
- **Desktop endpoint defaults:** they still name `login.onorca.dev`, `relay.onorca.dev` and `push.onorca.dev` (`profile-cloud-auth-config.ts:29-31`, `runtime/push/push-gateway-origin.ts:8`), so Kairo Cloud needs its own overrides.

## Top five risks for Kairo Cloud (ranked)

1. **The connector verifier and webhook verifier do not exist in the repo.** Control: implement the Ed25519 host-proof check (signature, ±N s window, nonce store, pubkey TOFU, reset only after a fresh sign-in) and per-adapter HMAC with timestamp and delivery-id dedupe before accepting any traffic.
2. **Same-UID agents can read the host keys and the daemon token.** The connector host key and X25519 key are unsealed (0600 only). Control: seal both with `safeStorage`/orcad sealing, bind the server to them so it can revoke, and keep them out of agent env and workspaces.
3. **The relay JWT `iss` is optional on the edge** (`relay-edge/src/jwt.ts:46`). Control: require `iss`, `aud` and a short `exp` (≤15 min `[U]`) everywhere, ES256 only, and publish a rotatable JWKS.
4. **The plaintext fallback for API keys** (`encrypted-api-key-file-store.ts:132-140`) can silently store the Composio key unsealed on headless or Linux hosts. Control: refuse to store, or require orcad host-key sealing with a visible warning, as the cloud session already does.
5. **Proxy/IP trust and the platform coupling.** The GFE-specific XFF logic, amd64-only images, and Workers/GCP-only components break a self-hosted ARM VM. Control: a configurable trusted-proxy count, multi-arch image builds in CI, and replacing the Workers and GCP-admin parts with plain Node services behind one ingress.
