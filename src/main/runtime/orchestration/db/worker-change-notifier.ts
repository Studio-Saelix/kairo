export type WorkerChangeDb = {
  getDispatchContextById(id: string): { creator_orca_session_id?: string | null } | undefined
}

type WorkerChangeNotifierDeps = {
  getListener: () => ((sessionId: string) => void) | undefined
  getDb: () => WorkerChangeDb
  isClosed: () => boolean
}

/** After the writes that fired it, so the read sees committed rows and never runs inside a trigger;
 *  one read per Dispatch per tick, one notice per session. */
export class WorkerChangeNotifier {
  private changedDispatchIds: Set<string> | null = null

  constructor(private readonly deps: WorkerChangeNotifierDeps) {}

  note(dispatchId: string): void {
    if (!this.deps.getListener()) {
      return
    }
    if (this.changedDispatchIds) {
      this.changedDispatchIds.add(dispatchId)
      return
    }
    const changed = new Set([dispatchId])
    this.changedDispatchIds = changed
    queueMicrotask(() => {
      this.changedDispatchIds = null
      if (this.deps.isClosed()) {
        return
      }
      const db = this.deps.getDb()
      const sessions = new Set<string>()
      for (const id of changed) {
        const sessionId = db.getDispatchContextById(id)?.creator_orca_session_id
        if (sessionId) {
          sessions.add(sessionId)
        }
      }
      for (const sessionId of sessions) {
        this.deps.getListener()?.(sessionId)
      }
    })
  }
}
