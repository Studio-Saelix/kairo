# Signed Kairo updates

Kairo verifies an Ed25519 signature on every downloaded update before the native updater may
install it. Verification uses the public keys in
`src/shared/updater/update-signing-keys.json`; the private seed exists only as the GitHub Actions
secret `KAIRO_UPDATE_SIGNING_KEY`.

## What a release signs

For every Linux artifact the release workflow writes `<filename>.sig` beside it:

```text
kairo-update-v1 <kid> <sha512-hex> <filename>
```

That line is signed with Ed25519 and stored as a JSON envelope:

```json
{ "kid": "kairo-2026-01", "signature": "<base64 of 64 bytes>" }
```

The app hashes the downloaded artifact itself, rebuilds the line with the active feed's artifact
name, and refuses to install when the signature is missing, malformed, uses an unknown `kid`, or
does not match. It also refuses a version that is not newer than the running one, except for an
explicit pinned-build jump.

## Owner setup (one time)

Run these commands locally. The secret is piped on stdin, so the seed never appears in shell
history or CI logs.

```sh
# 1. Create the keypair. The seed is written to a file, not the terminal log.
node config/scripts/release/create-update-signing-key.mjs kairo-update-seed.b64

# 2. Commit the printed public key under its kid in
#    src/shared/updater/update-signing-keys.json (the default kid is kairo-2026-01).

# 3. Store the seed as the repository secret.
gh secret set KAIRO_UPDATE_SIGNING_KEY --repo Studio-Saelix/kairo < kairo-update-seed.b64

# 4. Delete the local seed.
rm kairo-update-seed.b64
```

The release workflow refuses to sign a real release when the secret's derived public key does not
match the committed key for that `kid`. A throwaway tag containing `dryrun` is allowed to sign
before the key is committed so the pipeline can be exercised.

## Rotation

Add the new public key under a new `kid` in `src/shared/updater/update-signing-keys.json` first,
then point the signing step's `KAIRO_UPDATE_KID` at it. The app carries both keys, so updates
signed by either are accepted until the old key is removed in a later release.
