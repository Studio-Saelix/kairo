import { isTuiAgent } from '../../../shared/agent-launch/catalog/tui-agent-config'

export type ObjectiveReviewAgentSelection =
  | { ok: true; agent: string }
  | { ok: false; message: string }

export const OBJECTIVE_REVIEWER_SETTING = 'objectiveReviewerAgent'

/** The owner's budget rule: a reviewer is never Claude or an Opus model. */
export function isForbiddenReviewerAgent(agent: string): boolean {
  return /claude|opus/i.test(agent)
}

/** The configuration a code objective checks before it can dispatch any worker. */
export function objectiveReviewerReadiness(configured: string | null | undefined): Readonly<{
  ready: boolean
  message: string
}> {
  const agent = configured?.trim() ?? ''
  return agent.length === 0
    ? {
        ready: false,
        message: `no objective reviewer is configured; set ${OBJECTIVE_REVIEWER_SETTING} to a non-Claude TUI agent.`
      }
    : {
        ready: true,
        message: `${OBJECTIVE_REVIEWER_SETTING} is set to ${agent}.`
      }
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
      message: `review_unavailable: ${objectiveReviewerReadiness(null).message} No code objective can start until it is set.`
    }
  }
  if (!isTuiAgent(configured)) {
    return {
      ok: false,
      message: `review_unavailable: objectiveReviewerAgent is set to ${configured}, which is not a supported agent.`
    }
  }
  if (isForbiddenReviewerAgent(configured)) {
    return {
      ok: false,
      message: `review_unavailable: objectiveReviewerAgent is set to ${configured}, which is Claude/Opus; the owner's budget rule forbids dispatching it.`
    }
  }
  if (input.disabled.includes(configured)) {
    return {
      ok: false,
      message: `review_unavailable: objectiveReviewerAgent is set to ${configured}, which is disabled.`
    }
  }
  if (!input.installed.includes(configured)) {
    return {
      ok: false,
      message: `review_unavailable: objectiveReviewerAgent is set to ${configured}, which is not installed.`
    }
  }
  if (configured === input.implementationAgent) {
    return {
      ok: false,
      message: `review_unavailable: objectiveReviewerAgent is set to ${configured}, which is also the implementation agent; set it to a different agent so the review is independent.`
    }
  }
  return { ok: true, agent: configured }
}
