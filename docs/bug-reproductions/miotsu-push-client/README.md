# Miotsu push client visual check

These screenshots come from a running Kairo app built by this branch, with a disposable E2E profile
and an in-memory Miotsu credential store. The app connected to a local Miotsu main compose stack
(`0f4c15c3`) with a synthetic account, team, project, issue and scoped integration token. No owner
profile, real token, hostname, user name, IP address or local path is used in the screenshots.

- `app-task-page-empty.png`: the Miotsu task page before an objective exists.
- `app-task-page-pushed.png`: an objective addressed to this delivery, showing `By push` and
  `Addressed to QA Push Bench`.
- `app-task-page-cancelled.png`: the same row after a cancel frame, updated to `Cancelled` without a
  reload.
- `app-integration-card-connected.png`: the connected Miotsu card with delivery health.
- `app-integration-card-disconnected.png`: the same card after a disconnect outside the card, with
  `Not connected` and no connected token row, without a reload.

The distribution was also built with `electron-builder --linux dir --x64` on this branch and passed
its packaged runtime checks. The UI screenshots were taken from the built `out` tree because the
packaged Electron app needs an isolated OS keychain; the E2E memory store is available only to an
unpackaged build.

The screenshots are produced by a one-off Playwright script against the local Miotsu stack. The
script is not committed because it needs freshly minted synthetic credentials and a running compose
project. The stack and the app profile are removed after the run.
