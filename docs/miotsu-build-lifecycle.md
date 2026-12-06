# Miotsu build job lifecycle

One job is one objective on one Kairo connection, keyed by `(connectionKey, objectiveId)`. Every input for that job goes through one serialized mailbox in `src/main/miotsu/build/miotsu-job-runner.ts`. The runner is the only owner of transitions; the push stream, the scheduler, the settings change and the UI never advance a job themselves.

## States

| State       | Meaning                                                                      | Leaves for                          |
| ----------- | ---------------------------------------------------------------------------- | ----------------------------------- |
| `waiting`   | A frame is accepted; admission or a workspace is next                        | `workspace`, `blocked`, `cancelled` |
| `workspace` | The worktree exists and is being verified                                    | `claimed`, `blocked`, `cancelled`   |
| `claimed`   | The branch is claimed but not started                                        | `started`, `blocked`, `cancelled`   |
| `started`   | The claim is started and workers may run                                     | `blocked`, `cancelled`, `done`      |
| `blocked`   | A local gap holds the job; it stays retryable (a `stopping:` reason retries) | `waiting`, `started`, `cancelled`   |
| `cancelled` | Miotsu cancelled the held revision, or a newer revision stopped the old Run  | terminal                            |
| `done`      | The objective is terminal on Miotsu                                          | terminal                            |

There is no extra job store beside the objective: the durable build row, the job mailbox and the existing Run association are the state. A newer revision is first written to the mailbox, so a crash between the stream cursor and the build row can be replayed.

## Events

- `frame`: a push or reset frame. It writes the durable mailbox frame, then a `revision` event, then the `frame` event.
- `revision`: fences the old Run, requests every active Dispatch to stop and waits for settlement, then writes `waiting` for the newer revision before any admission read or worktree. A stop failure leaves a retryable `blocked` row whose reason starts `stopping:`.
- `cancel`: a strictly older cancel is ignored; a cancel for the held or a newer revision is reconciled. Receipt writes a durable execution fence immediately, outside the job queue, so a blocked advance cannot delay it. The handler then stops the Run and stores `cancelled`.
- `advance`: the five-minute scheduler tick for a Miotsu objective. It calls the same `advance` port from inside the job mailbox instead of racing the frame handler.
- `resume`: a reconnect or settings change. It replays mailbox frames and cancels and retries `waiting`, `workspace`, `claimed` and `blocked` rows.
- `launch result`: the dispatch result for one Task. The launch slot is a fenced lease, not a boolean.
- `settings change`: a `resume` that re-reads `receiveBuilds` before the workspace, before the claim and before the start. A pre-start claim is released when the switch is off.

## Rules

1. A newer revision sets the job's visible revision as soon as its frame is accepted. An in-flight older handler checks a cancellation token at every boundary: after admission, after the workspace, before the claim, before the start and before the advance. It never claims after supersession. If it already started, it stops the Run.
2. A newer revision's `revision` event stops the old Run and stores `waiting` for the newer revision before the frame event reads Miotsu. If Miotsu has not reached that revision yet, the job becomes `blocked` with the revision it is waiting for, not `workspace`.
3. A launch slot is `pending:<taskId>:<random>`. One compare-and-set wins a null or stale slot; the winner renews every quarter of a two-minute lease while the launch waits. The renewal timer is cleared in `finally` on every path, its callback cannot throw after the database closes, and a rejected adapter is recorded as a local refusal rather than an unhandled rejection. `complete` and `release` change the row only while the token still owns it, so a stale holder cannot write a result or clear another owner's slot.
4. The scheduler route submits an `advance` event to the same mailbox, and the dispatch path rechecks the execution fence after an awaited branch sync. Two advances for one job are serialized; a second advance cannot launch while the first is inside `launch`, and a cancel during the sync refuses the launch.
5. `resume` is idempotent. A `started` row returns without starting again; a `blocked` row retries; a `waiting` row re-admits. A crash after a durable frame but before the build row is replayed from the mailbox.
6. Every job ends `started`, `blocked`, `cancelled` or `done`. A job that is superseded before a claim does not keep `workspace`: the newer revision's `revision` event replaces it, or the frame records that it is waiting for a revision Miotsu has not published yet.
7. The claim passes the admitted revision and graph version. A claim that moves forward is recorded at the claimed revision, never under the older job row; a claim that moves backwards or changes the graph at the same revision is released and refused.
8. The mailbox never prunes a pending frame or cancel. Clearing one job removes only that entry, because the stream already advanced its cursor past every stored event.
9. Repository identity is one parser everywhere: the origin keeps non-default ports, rejects an empty host and non-forge schemes such as `file:`, and folds `www.` and `ssh.github.com`. Admission and dispatch compare the same host and path.

## Invariants

- At most one worktree and one Run per `(objective, revision)`.
- No claim is made after a newer revision wins the job.
- An older in-flight handler cannot write over a newer row; the build store write is revision-guarded.
- A stale launch holder cannot complete or release a lease owned by another holder.
- The scheduler has no private path to `advance` for a Miotsu objective while the build engine is running.
- A stop that cannot settle every Dispatch leaves the worktree unusable by the newer revision until the stop succeeds.
- No mailbox clear drops a frame or cancel the stream already acknowledged.
