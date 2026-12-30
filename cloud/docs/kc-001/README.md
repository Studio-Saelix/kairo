# KC-001 — Kairo Cloud

Design and evidence for an independently operated Kairo Cloud: identity, the
connector service that Kairo's existing client already speaks, and GitHub
ingress. It exists because the three services Kairo needs are not public, while
their wire contract and the desktop client are.

Start with [architecture.md](architecture.md). It is a proposal for independent
review, not an approved design.

| Path                         | Contents                                                                                       |
| ---------------------------- | ---------------------------------------------------------------------------------------------- |
| `architecture.md`            | Decisions, topology, data model, delivery semantics, security, deployment, phases, owner gates |
| `adr/`                       | One decision per file, with the alternatives and their cost                                    |
| `github-app-requirements.md` | Exact GitHub App registration sheet for the owner                                              |
| `deployment-evidence.md`     | KC-H1 local and ARM64 deployment verification, with commands and outputs                       |
| `discovery/`                 | Read-only audits (KC-A1…A5) that the architecture is built on                                  |
| `../deployment.md`           | Deployment runbook for the ARM64 Compose stack (Caddy, Postgres, backups)                      |
| `identity-manual-flow.md`    | The identity endpoints exercised by hand, as the service implements them                       |

The deployment runbook lives at [`../deployment.md`](../deployment.md).

Evidence baseline: `Studio-Saelix/kairo` `a18a39dd45d`, upstream
`stablyai/orca` `8e3b3eb6363`, 2026-11-30.

Nothing in this directory authorizes a deployment. Public exposure, DNS,
provider-app registration, credentials and merges remain owner gates.
