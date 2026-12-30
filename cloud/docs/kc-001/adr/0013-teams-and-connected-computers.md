# ADR-0013: Separate teams, and approval for each connected computer

Status: accepted by the owner, 2026-12-26. Replaces the last consequence of [ADR-0004](./0004-identity-service.md), which allows a single customer, and gives the server sign-in the design that [architecture.md](../architecture.md) asks for in section 5.

## Context

The owner wants several independent people on one Kairo Cloud, each with their own hosts, and wants a server that Kairo is already paired with to join without a second full setup.

- **Teams.** Every record already belongs to one account. In a local test on 2026-12-26, two accounts couldn't see or change each other's data, even with the same host and record ids. But all accounts share one organization id and name, and nothing says what a team is.
- **Paired servers.** Kairo already lists them and can start a sign-in on each. Kairo Cloud answers 404, on purpose: whoever starts such a request can send the link to someone else and hope they approve it.
- **Revoking.** Revoking a host ends its connection, but not its sign-in, and a revoked host has no way back.

## Decision

### Teams

1. **A team is the boundary.** It owns its hosts, work, events, artifacts, shared skills, GitHub links and audit. Nobody in one team can read, change or even confirm the existence of anything in another.
2. **Each account becomes the only member of its own team.** No accounts are merged. Membership gets its own table, so people and roles can be added later without moving records. For now a person belongs to one team. A host stays with the person who connected it.
3. **Each team has its own id and name.** The oldest account keeps today's id, because Kairo forgets which artifacts it shared when that id changes. Any other account gets a new id, so its hosts forget theirs once. The artifacts themselves stay in Kairo Cloud.
4. **By invitation only.** The server command creates the account and its team. There is no public sign-up.
5. **Two things cross teams, as today:** a public link to an artifact or a shared skill, which works for anyone who has it, and the service status page, which only the accounts named in the server's settings can open.

### Approving a host

6. **Pairing grants nothing.** Two paired hosts stay two hosts. Each one that joins needs its own approval and gets its own sign-in, key and revoke.
7. **One request, one host.** The host starts it, either from **Sign in on <server>** in a paired Kairo or from its own terminal, because a server without a screen may have no other way in. It lasts 5 minutes, works once, and can only be collected by the host that started it. A cancelled, refused or expired request can't be used again.
8. **The page says who asked:**

   | Started from                              | What the page shows                                                                                                       |
   | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
   | A Kairo already signed in to this account | Which of your hosts asked, with a code to compare                                                                         |
   | The server's own terminal                 | That none of your hosts asked for this, and a field for the code on the server's screen. The link never contains the code |

   In the first case Kairo confirms the request to the cloud with its own sign-in, so a link from a stranger can't look like that. The server's name is shown as what the server calls itself.

9. **Approving needs a fresh authenticator code,** and the password too when that browser isn't signed in. Five wrong codes close the request. Being signed in never approves anything by itself.
10. **What an approved host can do:** what a signed-in desktop can do today, which is to report its work, collect events for its bots, and share artifacts and skills as that person. It can't open the console, confirm or approve another host's request, or act on another host. If it was signed in to another account, the page says that it will leave that one.
11. **Limits:** requests are limited by network address and in total, and a team keeps its limit of 20 hosts.

### Afterwards

12. **One sign-in belongs to one host.** It is tied to the host at its first connection and can't connect another. Sign-ins that exist today are tied the next time they connect.
13. **Revoking ends everything that host has:** its connection, its key and its sign-in, at once. Every other host keeps working. A new approval or sign-in brings it back.
14. **Paired hosts that haven't joined aren't listed.** Listing them would send the cloud the names of computers nobody approved. The page that lists your hosts explains how to start from Kairo, which has the list.
15. **No double counting.** A host reports only what runs on it, and says whether it runs work or only shows another host. One that only shows others appears in the list of hosts and is left out of every count.
16. **On record:** approved, refused, too many wrong codes, connected and revoked, with the time, and the host once it has connected. Never the code.

### Proof

17. **Tests with two teams run on every change.** Each team has several hosts, some with the same ids. They cover every console and host route, live updates, artifacts, skills, GitHub events, guessed addresses, revoking and reconnecting. A new route without a two-team test fails the build.

## Consequences

- Kairo needs a small change too: a paired desktop confirms the request it started, the terminal asks for the code to be typed, and each host says whether it runs work. An older desktop still works, but its request shows as one that none of your hosts asked for.
- A tricked approval stays possible. It would let a stranger's host receive events for this team's repositories and share files as this person. It can't reach the other hosts. The page's warning, the code and the revoke are the protection.
- After a revoke, someone has to sign in again on that host to bring it back, desktops included.
- The GitHub App stays limited to Studio Saelix's account until teams can invite people. Two teams whose members both have access to the same GitHub organization both get its events, as today.
- Roles, invitations from the console, separate sign-in and approval screens, passkeys, limits for each team and a load test come later. No one outside Studio Saelix gets a team before then.
