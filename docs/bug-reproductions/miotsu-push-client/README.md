# Miotsu push client visual check

These screenshots come from a running Electron app with a synthetic E2E profile, not fixtures. The
app connected to a local Saelix Connect stub that implements the execution profile and the push
delivery routes for this test only. No owner profile, real token, hostname, IP address or local path
is used.

- `app-task-page-before.png`: the Miotsu task page at origin/main, with the issue list only.
- `app-task-page-after.png`: the same page on this branch, with the read-only objectives block and a
  pushed objective recorded from the stream.
- `app-integration-card-before.png`: the connected Miotsu card at origin/main.
- `app-integration-card-after.png`: the same card on this branch with the delivery health line.

The stub serves a loopback address, so the card shows that loopback origin. The token is synthetic
and the profile is disposable.

The spec used for the after images is `tests/e2e/miotsu/miotsu-push-app.spec.ts`. The before images
were taken with the same stub and a before-only copy of that spec in a worktree at origin/main.
Run with an isolated display and a forced headful launch:

```sh
SKIP_BUILD=1 xvfb-run -a npx playwright test \
  tests/e2e/miotsu/miotsu-push-app.spec.ts --config tests/playwright.config.ts \
  --project=electron-headful --workers=1
```
