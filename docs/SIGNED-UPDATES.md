# Signed Kairo updates

Kairo verifies an Ed25519 signature on every downloaded update before the native updater may
install it. Verification uses the public keys in
`src/shared/updater/update-signing-keys.json`; the private seed exists only as the GitHub Actions
secret `KAIRO_UPDATE_SIGNING_KEY` on `Studio-Saelix/kairo`.

The secret is already provisioned. The committed current trust anchor is kid `kairo-1` with raw
32-byte public key `pPAE4+BbApapD2sc9PZ5S0z+UB8IK5O21aaG2VWWv7k=`. `kairo-2026-01` is the previous
kid for the same key (the name used before the rename); it stays accepted only until the first real
release and is then removed.

## What a release signs

For every Linux artifact the release workflow writes `<filename>.sig` beside it. The signed line is
exactly:

```text
kairo-update-v2 <kid> <version> <platform> <sha512-hex-lowercase> <filename>
```

`<version>` is the release's `package.json` version and `<platform>` is `linux-x64` or
`linux-arm64`, both read from the artifact being signed. Signing the version is what prevents a
compromised feed from serving an older, validly signed AppImage under a `9.9.9` manifest: every
release reuses the same filename, so the filename alone cannot bind identity.

The line is signed with Ed25519 and stored as a JSON envelope:

```json
{ "kid": "kairo-1", "signature": "<base64 of 64 bytes>" }
```

The app hashes the downloaded artifact itself, rebuilds the line from the manifest version, this
runtime's platform, the artifact name and that hash, and refuses to install when the signature is
missing, malformed, uses an unknown `kid`, or does not match. A manifest version that differs from
the signed version therefore fails to verify. It also refuses a version that is not strictly newer
than the running one, except for an explicit pinned-build jump. The legacy `kairo-update-v1` line is
not accepted.

## Key rotation

1. Generate the next Ed25519 key pair and add its kid to `update-signing-keys.json` as `previous`,
   demoting the old `current` key.
2. Update the `KAIRO_UPDATE_SIGNING_KEY` Actions secret and `KAIRO_UPDATE_KID` to the new key.
3. Ship one release signed with the new key. Installs that still hold an artifact signed by the
   old key keep verifying because it remains accepted for that release window.
4. Delete the old key from the keyring and this document after that release. There is no expiry:
   clients that never update keep trusting removed kids forever.

Signing refuses a kid marked `previous`; releases must always sign with the single `current` kid.

Only `Studio-Saelix/kairo` (plus the dev-channel repositories in the feed allowlist, which must hold
the same secret) may produce installable updates.

## Verification of a release

`release-linux.yml` verifies the draft before publishing. The verify job downloads the draft
release's artifacts and runs `config/scripts/release/verify-linux-artifacts.mjs`. That script
bundles `src/main/updater/signed-update/update-signature.ts` - the same gate the app installs
through - and fails the workflow if any `.AppImage` or `.deb` is missing a `.sig` or does not verify
against the committed key. It also validates both update manifests, every listed hash and
`SHA256SUMS`, then writes a verification record. The publish job downloads the release assets again
and matches their release id, asset ids, sizes and SHA-256 hashes against that record before it
flips the draft live.

## Residual risk

The verifier keyring and the release workflow live in the same repository, so anyone who can
commit to `main` can replace both. The signing step now requires its commit to be on `main` and the
repository ruleset rejects updating or deleting `v*` tags. The update signing key remains a
repository secret rather than an environment-scoped secret; relocating it was declined, so
same-repository workflow refs that can run on the protected tag lane can still reach it. That is an
accepted limit. The signature protects against a compromised feed or GitHub release assets, not
against a repository compromise. A stronger boundary needs a protected signing environment with
required reviewers, and ideally a signing workflow the app repository cannot modify. Treat a
repository compromise as equivalent to signing-key compromise, and rotate the key immediately.
