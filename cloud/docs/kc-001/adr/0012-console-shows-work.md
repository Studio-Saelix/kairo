# ADR-0012: The console shows work, keeps little of it, and never stores chat text

Status: accepted by the owner, 2026-12-26. Amends decision 4 of [ADR-0011](./0011-cloud-dashboard.md); its other decisions stand.

## Context

ADR-0011 keeps anything the console doesn't need off the page. The redesign adds objectives, a Board, bots and open questions, so the console now needs facts that only the hosts have today. Hosts already record them. The cloud keeps only a sequence number for the events a host sends, and only for chats linked to an outside conversation.

## Decision

1. **Shown:** objectives and tasks (title, state, stage, what each waits for, who has it, who handed it over), bots (state, current task), open questions with their choices, automations (name, schedule, last and next run), the number, title, project and state of linked Miotsu issues, and the number, title, state, checks, review and conflicts of linked pull requests.
2. **Never shown or stored:** code, diffs, file contents, terminal output, tool inputs and results, prompts, credentials and IP addresses. Delivery payloads and audit `detail` stay hidden, as ADR-0011 says.
   A chat shows of each step only its kind, a bare file or app name, how long it took and how many lines changed. Commands, paths and everything a step read or returned stay on the host. One exception: someone who asks what going back restores sees the paths of those files. All of this passes through like chat text and is never stored.
3. **Kept for how long:**

   | What                            | Kept                                                      |
   | ------------------------------- | --------------------------------------------------------- |
   | Objectives, tasks and bot state | While the host reports them, then 7 days after they close |
   | Questions and their answers     | 7 days after they close                                   |
   | A held message                  | Until it is delivered, refused or expired                 |
   | Chat text                       | Never. It passes through while a page has the chat open   |

4. **Protected how:** question, answer and message text is encrypted with a key held outside the database. Backups keep a copy until they expire. Titles are stored as they are, because search and sorting use them.
5. **Issues come from each host's own Miotsu connection, and pull requests from what its Kairo last read on GitHub.** The cloud holds no Miotsu key, and its GitHub App stays read only. Kairo Cloud has no Linear connection.
6. **Freshness is part of every fact.** Each record carries the time its host reported it. What a host reads elsewhere, on GitHub or in Miotsu, also carries the time it was read. When a host goes quiet, its facts read as last known.
7. **Every record names the person or bot that caused it and the team it belongs to,** from the first migration, because that can't be added to old records later.
8. **The host decides what it sends.** An older host sends nothing new, and the console says so and doesn't guess.

## Consequences

- The owner can see what is moving, what waits and how old that is, without opening the desktop app.
- The cloud database now holds titles and questions about private work. Someone who reads it with the key sees up to 7 days of closed questions, plus what is open.
- A chat can't be read in the browser while its host is away.
- Revoking a host removes its work, questions and held messages from the console.
- The Board groups by status until bots record a stage.
- A title that Kairo made from the first line of a prompt stays on the host, so some steps show without a name.
- A pull request is only as fresh as Kairo's own last read of it. An issue is read about every 5 minutes while its work is open, and rarely after that.
- A host reports work on `PUT /v1/connector/work`: once whole, then only what changed, and every minute that nothing did. A host the cloud hasn't heard from for 150 seconds counts as quiet.
