// Which pull requests, issue and workspace each piece of work has, as the console's last report read it.
import type { WorkIssue } from '../../../cloud/packages/connector-contract/src/work-messages'
import type { IssuePlace } from './console-work-linked-issues'

export type ConsolePullWork = {
  pullRequests: readonly string[]
  issue: { known: Pick<WorkIssue, 'key'>; place: IssuePlace } | null
  worktreeId: string | null
}

let work = new Map<string, ConsolePullWork>()

export function replaceConsolePullWork(next: Map<string, ConsolePullWork>): void {
  work = next
}

export function consolePullWorkOf(workId: string): ConsolePullWork | null {
  return work.get(workId) ?? null
}
