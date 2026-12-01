import type { MiotsuCredentialError } from '../../../../../shared/miotsu/miotsu-credential-types'
import type { MiotsuIssue } from '../../../../../shared/miotsu/miotsu-issue-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { MiotsuSelection } from '@/runtime/miotsu/runtime-miotsu-issue-client'

type IssueRead = { ok: true; issue: MiotsuIssue } | { ok: false; error: MiotsuCredentialError }

type TransitionWrite =
  | { ok: true; issue: MiotsuIssue }
  | { ok: false; error: MiotsuCredentialError }

export type MiotsuTransitionOutcome =
  | { kind: 'applied'; issue: MiotsuIssue }
  | { kind: 'conflict'; toStateId: string; issue: MiotsuIssue }
  | { kind: 'failed'; error: MiotsuCredentialError }

export type MiotsuTransitionDependencies = Readonly<{
  getIssue: (
    target: RuntimeClientTarget,
    selection: MiotsuSelection,
    issue: string
  ) => Promise<IssueRead>
  transition: (
    target: RuntimeClientTarget,
    selection: MiotsuSelection,
    args: { issue: string; toStateId: string; version?: number }
  ) => Promise<TransitionWrite>
}>

/**
 * Sends the version the user is looking at. A 412 re-reads the issue and hands the caller a
 * conflict; it never retries against the service's fresh read, which would overwrite silently.
 */
export async function runMiotsuTransition(
  input: {
    target: RuntimeClientTarget
    selection: MiotsuSelection
    issue: MiotsuIssue
    toStateId: string
    version: number
  },
  dependencies: MiotsuTransitionDependencies
): Promise<MiotsuTransitionOutcome> {
  const result = await dependencies.transition(input.target, input.selection, {
    issue: input.issue.id,
    toStateId: input.toStateId,
    version: input.version
  })
  if (result.ok) {
    return { kind: 'applied', issue: result.issue }
  }
  if (result.error.code !== 'precondition_failed') {
    return { kind: 'failed', error: result.error }
  }
  const current = await dependencies.getIssue(input.target, input.selection, input.issue.id)
  return current.ok
    ? { kind: 'conflict', toStateId: input.toStateId, issue: current.issue }
    : { kind: 'failed', error: result.error }
}
