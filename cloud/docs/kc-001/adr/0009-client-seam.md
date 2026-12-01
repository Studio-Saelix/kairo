# ADR-0009: A Kairo cloud policy seam instead of flipping Orca's constant

Status: proposed, 2026-11-30.

## Context

`src/shared/orca-cloud-policy.ts` sets `ORCA_HOSTED_CLOUD_CONFIGURED = false` and its comment says to keep it compile-time false and never derive availability from settings, saved credentials or environment. That policy exists to stop Kairo from accidentally contacting **Orca's** services. Flipping it would re-enable the services that read it — artifacts, skills, relay, push and team policy — which contradicts the objective; telemetry, diagnostics, feedback and the updater are gated by their own constants and are unaffected either way.

At the same time, `getOrcaCloudAuthConfig()` is the single choke point every hosted feature passes through, and the connector client is otherwise untouched.

## Decision

Add a separate, explicit policy for **our** cloud:

- `src/shared/kairo-cloud-policy.ts` exports `KAIRO_CLOUD_CONFIGURED` (build-time) and resolves `KAIRO_CLOUD_API_URL` / `KAIRO_CLOUD_CONNECTOR_URL` (https only). Packaged builds take the endpoint from the build, never from the environment: an env var that redirects a packaged app's sign-in is a phishing lever. Self-hosters set it when they build.
- The seam **ships off**. A build turns it on with `KAIRO_CLOUD_CONFIGURED=1`, which the release workflow sets only after the owner approves the endpoint and the service is live. Enabling it in every release would point users at a host with nothing behind it and turn a working connector UI into a sign-in wall plus retry traffic.
- `getOrcaCloudAuthConfig()` consults `KAIRO_CLOUD_CONFIGURED` and the Kairo endpoints.
- `ORCA_HOSTED_CLOUD_CONFIGURED` stays `false`, and keeps gating exactly what reads it today: artifacts, skills (three modules), relay, push and team policy. Telemetry, diagnostics, feedback and the updater have their **own** compile-time flags and do not read this constant — an earlier draft of this ADR claimed otherwise.
- `resolveConnectorOrigin()` prefers the Kairo connector URL; it must be wired, because it reads only `ORCA_CONNECTOR_URL` today.
- `isOrcaCloudSignInPage()` must accept our origin, or phone/paired-host sign-in refuses it.

## Consequences

- "No Orca-operated service in the path" is preserved literally: the Orca policy is still false.
- One policy file plus three call sites change (`getOrcaCloudAuthConfig`, `resolveConnectorOrigin`, and the sign-in page allowlist); the protocol path is untouched.
- Self-hosters can point a release build at their own instance without rebuilding, because the URL override is env-based and https-only.
- The two policies can drift; a boundary test asserts that enabling `KAIRO_CLOUD_CONFIGURED` never enables an Orca-only feature.
