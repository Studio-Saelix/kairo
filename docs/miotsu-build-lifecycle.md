# Miotsu build job lifecycle

One job is one objective on one Kairo connection, keyed by `(connectionKey, objectiveId)`. Every input for that job goes through one serialized mailbox in `src/main/miotsu/build/miotsu-job-runner.ts`. The runner is the only owner of transitions; the push stream, the scheduler, the settings change and the UI never advance a job themselves.

## States

| State       | Meaning                                                                     | Leaves for                          |
| ----------- | --------------------------------------------------------------------------- | ----------------------------------- |
| `waiting`   | A frame is accepted; admission or a workspace is next                       | `workspace`, `blocked`, `cancelled` |
| `workspace` | The worktree exists and is being verified                                   | `claimed`, `blocked`, `cancelled`   |
| `claimed`   | The branch is claimed but not started                                       | `started`, `blocked`, `cancelled`   |
| `started`   | The claim is started and workers may run                                    | `blocked`, `cancelled`, `done`      |
| `blocked`   | A local gap holds the job; it stays retryable                               | `waiting`, `started`, `cancelled`   |
| `cancelled` | Miotsu cancelled the held revision, or a newer revision stopped the old Run | terminal                            |
| `done`      | The objective is terminal on Miotsu                                         | terminal                            |

There is no extra job store beside the objective: the durable build row, the job mailbox and the existing Run association are the state. A newer revision is first written to the mailbox, so a crash between the stream cursor and the build row can be replayed.

## Events

- `frame`: a push or reset frame. It writes the durable mailbox frame, then a `revision` event, then the `frame` event.
- `revision`: stops the old Run if the stored revision is older and writes `waiting` for the newer revision before any admission read or worktree.
- `cancel`: applies only to the revision the job holds; an older or newer cancel is ignored. It stops the Run and stores `cancelled`.
- `advance`: the five-minute scheduler tick for a Miotsu objective. It calls the same `advance` port from inside the job mailbox instead of racing the frame handler.
- `resume`: a reconnect or settings change. It replays mailbox frames and cancels and retries `waiting`, `workspace`, `claimed` and `blocked` rows.
- `launch result`: the dispatch result for one Task. The launch slot is a fenced lease, not a boolean.

## Rules

1. A newer revision sets the job's visible revision as soon as its frame is accepted. An in-flight older handler checks a cancellation token at every boundary: after admission, after the workspace, before the claim, before the start and before the advance. It never claims after supersession. If it already started, it stops the Run.
2. A newer revision's `revision` event stops the old Run and stores `waiting` for the newer revision before the frame event reads Miotsu. If Miotsu has not reached that revision yet, the job becomes `blocked` with the revision it is waiting for, not `workspace`.
3. A launch slot is `pending:<taskId>:<random>`. One compare-and-set wins a null or stale slot; the winner renews every third of a five-minute lease while the launch waits. `complete` and `release` change the row only while the token still owns it, so a stale holder cannot write a result or clear another owner's slot.
4. The scheduler route submits an `advance` event to the same mailbox. Two advances for one job are serialized; a second advance cannot launch while the first is inside `launch`.
5. `resume` is idempotent. A `started` row returns without starting again; a `blocked` row retries; a `waiting` row re-admits. A crash after a durable frame but before the build row is replayed from the mailbox.
6. Every job ends `started`, `blocked`, `cancelled` or `done`. A job that is superseded before a claim does not keep `workspace`: the newer revision's `revision` event replaces it, or the frame records that it is waiting for a revision Miotsu has not published yet.

## Invariants

- At most one worktree and one Run per `(objective, revision)`.
- No claim is made after a newer revision wins the job.
- An older in-flight handler cannot write over a newer row; the build store write is revision-guarded.
- A stale launch holder cannot complete or release a lease owned by another holder.
- The scheduler has no private path to `advance` for a Miotsu objective while the build engine is running.
