# Identity manual flow — sign-in → session → refresh → connector-token

A reproducible run against a local service. It exercises the real approve page, the one-use code,
PKCE verification, refresh rotation and the Ed25519 host proof, and prints no tokens.

## 1. Throwaway database and service

```sh
docker run -d --rm --name kairo-pg -e POSTGRES_PASSWORD=dev -e POSTGRES_USER=kairo \
  -e POSTGRES_DB=kairo -p 127.0.0.1:55432:5432 postgres:17-alpine

cd cloud
export DATABASE_URL=postgres://kairo:dev@127.0.0.1:55432/kairo
export PUBLIC_BASE_URL=http://127.0.0.1:18080
export PORT=18080
export SESSION_SIGNING_KEY="$(node -e "console.log(require('node:crypto').generateKeyPairSync('ec',{namedCurve:'P-256'}).privateKey.export({format:'der',type:'pkcs8'}).toString('base64'))")"
export SESSION_SIGNING_KEY_ID=local-1
export TOKEN_ENCRYPTION_KEY="$(openssl rand -base64 32)"
export AUTH_ORG_ID=kairo AUTH_ORG_NAME=Kairo

pnpm --filter @kairo-cloud/app migrate
pnpm --filter @kairo-cloud/app build
```

## 2. Create the operator account

The password is the first stdin line, the base32 TOTP secret the second. Neither appears in argv.

```sh
export KAIRO_FLOW_PASSWORD='correct horse battery staple'
export KAIRO_FLOW_TOTP='JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP'
printf '%s\n%s\n' "$KAIRO_FLOW_PASSWORD" "$KAIRO_FLOW_TOTP" \
  | node apps/kairo-cloud/dist/cli/account.js create \
      --email owner@example.test --password-stdin --totp-stdin
```

## 3. Start the service and run the flow

```sh
node apps/kairo-cloud/dist/index.js &          # listens on $PORT (default 8080)
# PORT=18080 in the env above if 8080 is taken.

KAIRO_FLOW_BASE_URL=http://127.0.0.1:18080 \
KAIRO_FLOW_EMAIL=owner@example.test \
KAIRO_FLOW_PASSWORD="$KAIRO_FLOW_PASSWORD" \
KAIRO_FLOW_TOTP="$KAIRO_FLOW_TOTP" \
node apps/kairo-cloud/scripts/manual-identity-flow.mjs
```

Expected summary (ids and timestamps differ):

```json
{
  "authorizePage": "ok (CSP, no script, approval form)",
  "authorizationCode": "issued and consumed",
  "session": { "userId": "…", "expiresAt": 1790… },
  "refresh": { "rotated": true, "expiresAt": 1790… },
  "connectorToken": {
    "minted": true,
    "audience": "kairo-connector",
    "purpose": "connector",
    "subMatchesUserId": true,
    "mid": "manual-…",
    "expiresAt": 1790…
  }
}
```

The script fails if the page contains a script, the session response is cacheable, the refresh
token does not rotate, `connector-token` returns a `wakeToken`, or the token's `sub` differs from
`cloud.userId`.

## What is proved

- The authorize page renders the request's label and a user code, with CSP and no inline script.
- Approval requires email, password (scrypt) and TOTP; the code is one-use, 60 s and bound to the
  client, redirect URI, nonce, state, PKCE challenge and local profile id.
- Session exchange returns the client's exact shape with epoch-millisecond timestamps.
- Refresh rotates the token; within 60 s a replay returns the same successor, later it revokes the
  family (`401 {error:'invalid_refresh_token'}`).
- Connector-token verifies the Ed25519 proof over
  `orca-connector-host-proof/v1\n{userId}\n{machineId}\n{publicKey}\n{signedAt}\n{nonce}\nmint`,
  records the TOFU binding and mints a 5-minute `aud=kairo-connector` token with `sub` equal to
  `cloud.userId` and `mid` equal to the machine id.

The automated equivalents live in `src/identity/identity.postgres.test.ts` and run with
`TEST_DATABASE_URL` against a throwaway `postgres:17-alpine` schema.
