// Issues from Kairo Cloud's console (ADR-0014), through the sign-in this computer has to each tool.
import {
  CONSOLE_PULL_LIMITS,
  type ConsoleIssue
} from '../../../cloud/packages/connector-contract/src/console-pull-messages'
import type { ConsoleAction } from '../../../cloud/packages/connector-contract/src/console-action-messages'
import {
  refusedBecause,
  refusedSaying,
  type ConsoleOutcome
} from '../console-actions/console-action-outcome'
import type { ConsolePullWork } from './console-pull-work'
import type { ConsoleIssueTool, ConsoleReadIssue } from './console-issue-tools'
import { said } from './console-pull-actions'

export type IssueAction = Exclude<
  Extract<ConsoleAction, { do: `issue.${string}` }>,
  { do: 'issue.create' }
>

export type ConsoleIssueDeps = {
  toolOf: (
    place: NonNullable<ConsolePullWork['issue']>['place'],
    deliveryId: string
  ) => ConsoleIssueTool
  /** It moved: read it again, and tell the console. */
  moved: () => void
}

const shown = ({ title, state, states }: ConsoleReadIssue): ConsoleIssue => ({
  title,
  state,
  states: states.filter(({ name }) => name !== state).slice(0, CONSOLE_PULL_LIMITS.states)
})

export async function runIssueAction(
  deps: ConsoleIssueDeps,
  work: ConsolePullWork,
  action: IssueAction,
  deliveryId: string
): Promise<ConsoleOutcome> {
  if (!work.issue) {
    return refusedBecause('not_found')
  }
  const tool = deps.toolOf(work.issue.place, deliveryId)
  const issue = await tool.read()
  if (!issue) {
    return refusedSaying('failed', 'Its tool didn’t answer Kairo, or this sign-in can’t see it.')
  }
  // Linked to another one since the page read it.
  if (action.key !== issue.key && action.key !== work.issue.known.key) {
    return refusedBecause('changed')
  }
  switch (action.do) {
    case 'issue.open':
      return { ok: true, answer: { issue: shown(issue) } }
    case 'issue.move': {
      const isOffered = shown(issue).states.some(({ id }) => id === action.to)
      if (action.from !== issue.state || !isOffered) {
        return refusedBecause('changed', { issue: shown(issue) })
      }
      const outcome = said(await issue.move(action.to))
      if (outcome.ok) {
        deps.moved()
      }
      return outcome
    }
    case 'issue.comment':
      return said(await tool.comment(action.text))
    case 'issue.link':
      if (!work.pullRequests.includes(action.url)) {
        return refusedBecause('not_found')
      }
      return tool.link
        ? said(await tool.link(action.url))
        : refusedSaying('invalid', 'Kairo can’t link pull requests in this tool.')
  }
}
