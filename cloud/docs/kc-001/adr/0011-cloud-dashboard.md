# ADR-0011: A read-only console on the identity origin; no host control

Status: accepted by the owner, 2026-12-01: the recommended scope, a read-only console plus two cloud-side actions (delete an artifact, revoke a machine); host control deferred. Design: [`dashboard-design.md`](../dashboard-design.md).  
Decision 4 is amended by [ADR-0012](./0012-console-shows-work.md), and decision 5 is replaced by [ADR-0014](./0014-console-actions-on-a-host.md).

## Context

The owner wants a cloud dashboard to sign in and manage features, bots and agents. The cloud owns identity, machines, GitHub bindings, the delivery queue, artifacts and the audit log. For bots it holds only a copy of each host's bots and event rules, which every hello replaces (`cloud/apps/kairo-cloud/src/connector/connector-service.ts:299-311`). Automations, schedules, chats, agents, runs and permission modes stay on the host. The KC-A8 brief directs that the cloud must not become a central execution platform, and `AGENTS.md:9` gives each mission one lifecycle owner.

The only browser credential today, `__Host-kairo_auth`, is a stateless hash that cannot be revoked and only pre-fills the sign-in email (`cloud/apps/kairo-cloud/src/identity/identity-service.ts:308-335,360-365`).

## Decision

1. Build a **read-only console** (option A), plus exactly two cloud-side actions from option B: delete an artifact and revoke a machine. Both are audited and require a fresh TOTP. Reject requeueing deliveries and suspending installations from the cloud: the first would run an agent again on the host, the second becomes a second source of truth the next webhook overwrites.
2. Serve it from the **same app on the identity origin** under `/admin`, behind the existing host guard. It is never served from the artifacts origin. Caddy stays unchanged; the app sets a strict CSP and `no-store`.
3. Sign in through the **existing authorize page, password and TOTP** as a second client (`kairo-console`). That client may use exactly one same-origin callback. The result is a server-side `console_sessions` row tied to a `session_families` row, carried in a `__Host-` cookie that is HttpOnly and SameSite=Strict. Disabling an account or revoking a family ends it. Every non-GET needs a CSRF token plus a matching Origin; destructive actions also need a fresh TOTP.
4. Show nothing the console does not need: no delivery payloads, no audit `detail` (the app gets a column-level grant without it), no third-party member lists, and no secrets, tokens or IPs. Every route is a GET except the console's own sign-in plumbing and those two actions.
5. **No host control** (option C) without a separate ADR. That ADR must define a cloud→host command channel the host can refuse, an authorization model and a revocation story.

## Consequences

- One identity system and one revocation path. The console adds a table and a grant, not a new service.
- The owner can see why an event did not reach a bot, whether a host is offline, and whether the deployment is healthy. They cannot pause bots or edit automations from the browser; those stay in the desktop app.
- Deployment-wide data (webhook counters, unmatched rejections, readiness) needs an operator notion that `accounts` lacks. Until the owner decides, it comes from config.
- The identity origin now serves interactive HTML beyond the sign-in page. Its CSP and cookie scope must be reviewed with every console change.
