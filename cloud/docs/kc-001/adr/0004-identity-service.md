# ADR-0004: A bespoke OAuth2/PKCE identity service behind the existing endpoints

Status: proposed, 2026-11-30. **Owner decision requested** (architecture.md §15.2).

## Context

The desktop expects a specific identity surface it cannot be talked out of without client changes:

- `GET …/authorize` with `client_id, response_type=code, redirect_uri, scope, nonce, state, code_challenge, code_challenge_method, local_profile_id`; `machine_label`, `machine_platform` and `sign_in_from` are optional and only the paired-host builder sends them (`buildOrcaAccountAuthorizeUrl`).
- `POST …/session` with `{code, codeVerifier, nonce, redirectUri, state, localProfileId}` returning a fixed session object (`profile-cloud-client.ts:166`).
- `POST …/refresh`, `…/capabilities`, `…/profile`, `…/org`, `…/logout`.
- `POST …/connector-token` returning a 5-minute token carrying `(sub, mid)`.
- Capability flags consumed by the client and, later, by relay (`relay.use`).

The directive also says: evaluate existing open-source identity infrastructure, do not invent cryptographic protocols.

## Decision

Implement these endpoints ourselves using standard primitives: OAuth2 authorization code + PKCE, ES256 JWTs with a JWKS, opaque rotating refresh tokens (hashed at rest), scrypt password hashing, and **mandatory TOTP**. No custom cryptography, no custom token format.

Two properties are part of the decision because the security review showed the design was unsafe without them: every authorize requires an interactive approval step (a cookie alone never completes a flow), and the connector-token mint verifies the client's Ed25519 host proof so a machine id is not a bearer value.

## Options considered

| Option                               | Why not now                                                                                                                                                                                                                                                                         |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Zitadel / Keycloak / Authentik / Ory | Each still needs an adapter service to expose Orca's endpoint names, Orca's session object, `(sub, mid)` connector tokens and capability flags. That adapter is most of the work, plus a second database, a second upgrade path, and a much larger resource footprint on a 4 GB VM. |
| GitHub as the only identity provider | Couples Kairo sign-in to a provider account, and the desktop's flow is provider-agnostic; also unusable when GitHub is down or for a user without GitHub                                                                                                                            |
| Email magic links                    | Requires SMTP deliverability and a mail reputation we do not have                                                                                                                                                                                                                   |

## Consequences

- We own authentication code, which is the highest-risk code in the service. Mitigations: standard libraries only, a small surface, an independent security review before deployment, and integration tests for replay, PKCE mismatch, refresh reuse and token forgery.
- Replacing this module with an OIDC provider later stays possible: the endpoints and token shapes are the interface, so an adapter can sit in front of a real IdP.
- No public sign-up: accounts are created by an operator command. Each account has a team of its own, as [ADR-0013](./0013-teams-and-connected-computers.md) decides; this first allowed a single customer.
