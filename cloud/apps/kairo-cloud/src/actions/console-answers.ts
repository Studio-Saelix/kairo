import type { ConsoleAnswer } from '@orca-cloud/connector-contract'

/**
 * What a host answered, handed straight to the page that waits for it and never stored. One process
 * serves a deployment; an answer that comes while it restarts is lost, and the page asks again.
 */
export class ConsoleAnswers {
  private readonly waiting = new Map<string, (answer: ConsoleAnswer) => void>()

  /** Resolves with the answer, or null once `ms` pass or `signal` aborts. */
  wait(id: string, ms: number, signal?: AbortSignal): Promise<ConsoleAnswer | null> {
    return new Promise((resolve) => {
      const finish = (answer: ConsoleAnswer | null): void => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', give)
        this.waiting.delete(id)
        resolve(answer)
      }
      const give = (): void => finish(null)
      const timer = setTimeout(give, ms)
      signal?.addEventListener('abort', give, { once: true })
      this.waiting.set(id, finish)
    })
  }

  settled(id: string, answer: ConsoleAnswer = {}): void {
    this.waiting.get(id)?.(answer)
  }
}
