# Signed Kairo updates

Kairo verifies an Ed25519 signature on every downloaded update before the native updater may
install it. Verification uses the public keys in
`src/shared/updater/update-signing-keys.json`; the private seed exists only as the GitHub Actions
secret `KAIRO_UPDATE_SIGNING_KEY` on `Studio-Saelix/kairo`.

The secret is already provisioned. The committed trust anchor is kid `kairo-1` with raw 32-byte
public key `pPAE4+BbApapD2sc9PZ5S0z+UB8IK5O21aaG2VWWv7k=`.

## What a release signs

For every Linux artifact the release workflow writes `<filename>.sig` beside it. The signed line is
exactly:

```text
kairo-update-v1 kairo-1 <sha512-hex-lowercase> <filename>
```

That line is signed with Ed25519 and stored as a JSON envelope:

```json
{ "kid": "kairo-1", "signature": "<base64 of 64 bytes>" }
```

The app hashes the downloaded artifact itself, rebuilds the line with the active feed's artifact
name, and refuses to install when the signature is missing, malformed, uses an unknown `kid`, or
does not match. It also refuses a version that is not newer than the running one, except for an
explicit pinned-build jump.
