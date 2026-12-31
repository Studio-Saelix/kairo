// What someone just did from the console shows there with the next report, not the next round of reads.
const listeners = new Set<() => void>()
let actedAt = 0

/** When an issue was last changed from the console: whatever was read before then is old. */
export const consoleActedAt = (): number => actedAt

export function onConsoleActed(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function consoleActed(): void {
  actedAt = Date.now()
  listeners.forEach((listener) => listener())
}
