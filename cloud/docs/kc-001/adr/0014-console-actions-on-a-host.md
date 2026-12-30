# ADR-0014: The console may act on a host in listed groups, and the host can refuse

Status: accepted by the owner, 2026-12-27. The first two groups are built. The others are not. Replaces decision 5 of [ADR-0011](./0011-cloud-dashboard.md), which asks for a command channel the host can refuse, an authorization model and a revocation story.

## Context

The owner wants to do from the browser what Kairo can already do from the phone app or a paired desktop. An earlier draft allowed four actions only. The owner dropped that limit on 2026-12-26.

Hosts already collect deliveries from the cloud, and the contract already carries a message, an answer and a cancel for outside conversations. An answer lives 5 minutes there and a held message up to 24 hours. Nothing takes a chat back a step, nothing carries the other actions below, and a question doesn't say whether its approval can be undone.

## Decision

1. **Actions belong to four groups, and each action is listed by name:**

   | Group                    | Actions                                                                                                                                                                           | Step                     |
   | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
   | Bots and automations     | Open a chat, message, answer, stop, go back, send or remove a waiting message; pause a bot and change its settings; pause, resume, run, stop, create, edit and delete automations | 3 and 4                  |
   | Pull requests and issues | Create, link, comment, mark ready, ask for a review, rerun checks, merge; create, move and comment on issues in every project tool that allows it                                 | 3a                       |
   | Files and commits        | Read and edit files, stage, discard, commit, push, change branch; create, sleep and remove workspaces                                                                             | 4a                       |
   | Terminal and browser     | Terminal, Kairo's browser, agent accounts                                                                                                                                         | 4b, after its own record |

   The host refuses any action that isn't on its own list, whatever the cloud sends. Adding a group needs a record. Adding an action to a group needs a line here.

2. **Each group has a switch on each host.** All start off, so connecting a host never grants control by itself. Only a Kairo desktop app, on the host or paired with it, can turn one on. A browser and the phone app can't.
3. **The channel is the existing queue.** The host collects, and the cloud never opens a connection to it. Console actions get their own source, so a host can tell them from outside conversations. Messages, answers, settings and pauses wait up to 24 hours. Everything else expires after 5 minutes. The terminal can't use a queue, so its record decides how it connects.
4. **Each action happens once.** It carries an id, and the host answers received, done, refused with a reason, or expired. The console shows that state and never assumes success.
5. **The host checks the present, not the page.** A late answer is refused if its question has closed. A stop names the exact turn. A merge names the commit, and an edit names the version of the file or automation it started from. If either has changed, the host refuses.
6. **Who may act:** the signed-in person, within their team. The cloud checks the session, CSRF and Origin. The host then checks its own link, its switches and its own approval rules. Roles arrive with the team step and only narrow this.
7. **Pull requests and issues are named by the work they belong to.** The host looks that work up itself, and refuses a pull request, an issue or a branch that isn't in it. A new issue goes to a project the host listed, and the host looks that up again too.
8. **Protection by effect:**
   - A confirmation: run an automation, create a pull request, push.
   - A fresh authenticator code: merge, delete, discard changes, restore files, sign in an agent, open a terminal, and any approval that can't be undone. A question with no mark counts as one that can't be undone. A push needs no code, because branch protection on GitHub still applies.
9. **Pull requests go through the host's own GitHub sign-in,** and issues through its own sign-in to each project tool. The cloud's GitHub App stays read only and the cloud holds no key of a project tool.
10. **Cutting it off:** turning a switch off, or revoking the host, drops everything still waiting in it. Signing out or disabling the account ends the browser's part.
11. **An open chat is a read, not a connection.** A page that shows a chat asks its host for it through the same queue. The host then sends the chat, and each change to it, for as long as the cloud answers that a page still has it open. It stops when none has, when its switch goes off, or after a minute without an answer. The cloud holds a change only while it passes it on.
12. **Going back names the chat's version and the message to go back to.** The host refuses while the bot works, or when the chat has moved on. Files stay as they are unless the person asks for them too: then the page lists what changes, and a fresh authenticator code is needed.
13. **Nothing extra is kept.** File text, automation instructions and chat text pass through while a page is open. **Audit** records who did what, where and with what result, without the text.

## Consequences

- An account is worth more to an attacker with every group that is on. Someone who takes over a browser session can do what the open groups allow without a code: write to bots, pause automations, edit files, commit, and also push or run an automation, because a confirmation doesn't stop them. They can't merge, delete, open a terminal or approve what can't be undone without the code.
- Editing a file and pushing it can start other systems. The switch for files and commits is the protection there, so its text on the host says this.
- A message can still ask a bot for something harmful. The bot's own approval rules on the host are what stop that, as they do today.
- An older host doesn't announce these groups, so the console offers none for it.
- A host that stops halfway through an action, in a crash for example, can't say whether it happened. It says so, and doesn't do it again.
- Kairo can end a run only where the run has a chat of its own. Where it shares one, or runs in a terminal, the console says to stop it in Kairo.
- A stopped turn can't be continued from where it was. The bot reads the next message instead.
- What a chat went back past is gone from its host. A page that was open shows it, set aside, until it closes.
- The console makes a pull request only from a branch that is already on GitHub, with nothing left to commit or push. That comes with the group for files and commits.
- Pull requests are GitHub's only. A merge request on GitLab is still handled in Kairo.
- GitHub links an issue and a pull request by a line in the pull request, which also closes the issue with the merge. The console shows that line first. Linear and Miotsu get a link. Jira and GitLab get none.
- The console creates automations for a bot, on a schedule. One that runs in a project or on an event is still made in Kairo.
