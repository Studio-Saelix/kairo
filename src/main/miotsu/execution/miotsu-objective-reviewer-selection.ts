import { isTuiAgent } from '../../../shared/agent-launch/catalog/tui-agent-config'

export type ObjectiveReviewAgentSelection =
  | { ok: true; agent: string }
  | { ok: false; message: string }

/** The owner's budget rule: a reviewer is never Claude or an Opus model. */
export function isForbiddenReviewerAgent(agent: string): boolean {
  return /claude|opus/i.test(agent)
}

/**
 * Reviewer selection is explicit: the configured reviewer must exist, be enabled, be installed,
 * differ from the implementation agent and never be Claude/Opus. A missing configuration refuses
 * with a named reason instead of falling back to whatever agent happens to be installed.
 */
export function selectObjectiveReviewAgent(input: {
  configured: string | null | undefined
  installed: readonly string[]
  disabled: readonly string[]
  implementationAgent: string | null
}): ObjectiveReviewAgentSelection {
  const configured = input.configured?.trim() ?? ''
  if (configured.length === 0) {
    return {
      ok: false,
      message:
        'review_unavailable: no objective reviewer agent is configured; set one to a non-claude agent before dispatching.'
    }
  }
  if (!isTuiAgent(configured)) {
    return {
      ok: false,
      message: `review_unavailable: the configured reviewer ${configured} is not a supported agent.`
    }
  }
  if (isForbiddenReviewerAgent(configured)) {
    return {
      ok: false,
      message: `review_unavailable: the configured reviewer ${configured} is Claude/Opus; the owner's budget rule forbids dispatching it.`
    }
  }
  if (input.disabled.includes(configured)) {
    return {
      ok: false,
      message: `review_unavailable: the configured reviewer ${configured} is disabled.`
    }
  }
  if (!input.installed.includes(configured)) {
    return {
      ok: false,
      message: `review_unavailable: the configured reviewer ${configured} is not installed.`
    }
  }
  if (configured === input.implementationAgent) {
    return {
      ok: false,
      message: `review_unavailable: the configured reviewer ${configured} is also the implementation agent, so the review cannot be independent.`
    }
  }
  return { ok: true, agent: configured }
}
