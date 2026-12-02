import { unlinkSync } from 'node:fs'

const pendingLeases = new Set<string>()

/** Record a lease for the process exit handler; the lease module stays free of synchronous fs. */
export function trackAppImageLeaseForExitCleanup(leasePath: string): void {
  pendingLeases.add(leasePath)
}

/** Exit handlers run after the event loop, so lease removal must be synchronous there. */
export function installAppImageLeaseExitCleanup(): void {
  process.once('exit', () => {
    for (const leasePath of pendingLeases) {
      try {
        unlinkSync(leasePath)
      } catch {
        // Liveness checks reclaim any lease that outlives this process.
      }
    }
    pendingLeases.clear()
  })
}
