# ADR-0008: Relay is deferred; upstream relay stays reusable

Status: accepted, 2026-11-30; reaffirmed after feasibility review, 2026-12-01. Studies: [`kc-a10-relay-feasibility.md`](../discovery/kc-a10-relay-feasibility.md) and its [review](../discovery/kc-a10-relay-feasibility-review.md).

## Context

The directive scopes relay to "only where necessary for the initial connector and automation workflow". The acceptance scenario does not involve a phone or a remote host: the bot runs on the host that received the event. Upstream `cloud/apps/relay` is public, dockerised, and needs an issuer + JWKS from the identity service — which we will have.

## Decision

Do not deploy relay in v1. Keep the identity service able to issue relay-audience tokens and expose JWKS, so that deploying upstream relay later is configuration, not development.

## Consequences

- Less to secure, deploy and back up in v1.
- Mobile "automatic" connection mode stays unavailable, as it is today under Kairo.
- If the owner later wants remote-host connectivity, the path is: run `cloud/apps/relay` with `ORCA_RELAY_JWKS_URL` pointing at our JWKS, add `relay.use` to capabilities, and mint relay tokens, all additive.

## Reaffirmed after the feasibility study, 2026-12-01

The owner asked for the relay to be attempted, so it was studied and reviewed rather than assumed. Both passes agree: one combined relay can run behind Caddy on the existing node with the current ES256 signer and no Google runtime identity, but it is not ready to deploy.

What the study and its review found that the original ADR did not account for:

- There is no relay-token mint route. The claim that the identity service can already issue relay-audience tokens was aspirational. The mint must also bind an enrolled, account-owned host key and require proof of possession; the desktop request currently carries only a public key and a derived id, which anyone can copy.
- A split director and cell needs GCP metadata heartbeats, so it is a code change, not configuration. The combined role is the only shape that works on this node.
- Admitting clients takes the penultimate `X-Forwarded-For` hop, assuming Google's edge. Behind one proxy that either collapses every client into one rate bucket or trusts a caller-supplied value.
- The QR pairing ticket can outlive its intended lifetime when an exchange never succeeds, and relay-only phones keep Orca origins and resume credentials, so a hard switch strands them until re-pairing.

Decision unchanged: do not deploy in v1. Skills sharing is the current parity work. If independence of mobile reach becomes necessary, the pilot is a private combined ARM deployment with owner-only mint, bounded QR tickets, trusted-proxy admission and a separate database dump, run alongside the existing Orca path until a paired phone works over cellular and back.
