import { describe, expect, it, vi } from 'vitest'

const service = vi.hoisted(() => ({
  pauseExecution: vi.fn(() => ({ paused: true })),
  resumeExecution: vi.fn(() => ({ paused: false })),
  retryExecutionTask: vi.fn(() => ({ paused: false })),
  cancelExecution: vi.fn(async () => ({ ok: true })),
  cancelClaim: vi.fn(async () => ({ ok: true })),
  evidence: vi.fn(async () => ({ ok: true })),
  complete: vi.fn(async () => ({ ok: true }))
}))

vi.mock('../../../../../miotsu/execution/miotsu-objective-scheduler', () => ({
  getMiotsuObjectiveService: () => service,
  startMiotsuObjectiveStatusScheduler: vi.fn()
}))

const { MIOTSU_OBJECTIVE_METHODS } = await import('./miotsu-objective-methods')

const context = {
  runtime: { parts: { orchestration: { getOrchestrationDb: () => ({}) } } }
}

function method(name: string) {
  const found = MIOTSU_OBJECTIVE_METHODS.find((entry) => entry.name === name)
  if (found === undefined) {
    throw new Error(`missing method ${name}`)
  }
  return found
}

function call(name: string, params: Record<string, unknown>) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the union of method handlers narrows to this call shape; the test names each method.
  const handler = method(name).handler as unknown as (
    input: Record<string, unknown>,
    ctx: unknown
  ) => Promise<unknown>
  return handler(params, context)
}

function handlerOf(
  name: string
): (
  input: Record<string, unknown>,
  ctx: unknown
) => Promise<{ ok: boolean; error?: { detail?: string } }> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test names the method whose result it reads.
  return method(name).handler as unknown as (
    input: Record<string, unknown>,
    ctx: unknown
  ) => Promise<{ ok: boolean; error?: { detail?: string } }>
}

describe('Miotsu objective control ingress', () => {
  it('routes pause, resume, retry and cancel to the executor controls', async () => {
    await call('miotsu.objective.pause', {
      objective: 'obj-1',
      runId: 'run-1',
      reason: 'hold',
      actionKey: 'pause-1'
    })
    await call('miotsu.objective.resume', {
      objective: 'obj-1',
      runId: 'run-1',
      actionKey: 'resume-1'
    })
    await call('miotsu.objective.retryTask', {
      objective: 'obj-1',
      runId: 'run-1',
      issueId: 42,
      actionKey: 'retry-1'
    })
    await call('miotsu.objective.cancelClaim', {
      objective: 'obj-1',
      runId: 'run-1',
      reason: 'stop',
      actionKey: 'cancel-1'
    })
    expect(service.pauseExecution).toHaveBeenCalledWith({
      objective: 'obj-1',
      runId: 'run-1',
      reason: 'hold',
      actionKey: 'pause-1'
    })
    expect(service.resumeExecution).toHaveBeenCalledWith({
      objective: 'obj-1',
      runId: 'run-1',
      actionKey: 'resume-1'
    })
    expect(service.retryExecutionTask).toHaveBeenCalledWith({
      objective: 'obj-1',
      runId: 'run-1',
      issueId: 42,
      actionKey: 'retry-1'
    })
    expect(service.cancelExecution).toHaveBeenCalledWith(
      expect.objectContaining({ actionKey: 'cancel-1', reason: 'stop' })
    )
    expect(service.cancelClaim).not.toHaveBeenCalled()
  })

  it('refuses evidence and completion from a worker agent that does not own the Run', async () => {
    const worker = {
      ...context,
      caller: { kind: 'local-cli' as const }
    }
    const evidenceHandler = handlerOf('miotsu.objective.evidence')
    const completeHandler = handlerOf('miotsu.objective.complete')
    const evidence = await evidenceHandler(
      { objective: 'obj-1', runId: 'run-1', issueId: 42 },
      worker
    )
    const completed = await completeHandler({ objective: 'obj-1', runId: 'run-1' }, worker)
    expect(evidence).toMatchObject({ ok: false, error: { detail: 'operator_required' } })
    expect(completed).toMatchObject({ ok: false, error: { detail: 'operator_required' } })
    expect(service.evidence).not.toHaveBeenCalled()
    expect(service.complete).not.toHaveBeenCalled()
  })
})
