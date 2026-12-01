import type {
  MiotsuAgentContext,
  MiotsuComment,
  MiotsuIssue,
  MiotsuIssueCommentsResult,
  MiotsuIssueGetResult,
  MiotsuIssueListResult,
  MiotsuPage
} from '../../shared/miotsu/miotsu-issue-types'
import { redactMiotsuAttachmentUrls } from '../../shared/miotsu/miotsu-text-redaction'

export function formatMiotsuIssueResult(result: MiotsuIssueGetResult): string {
  return result.ok ? redactMiotsuAttachmentUrls(formatMiotsuIssue(result.issue)) : ''
}

export function formatMiotsuIssueListResult(result: MiotsuIssueListResult): string {
  if (!result.ok) {
    return ''
  }
  return redactMiotsuAttachmentUrls(
    formatMiotsuPage(result.page, (issue) => {
      const state = issue.stateId === '' ? '' : ` [state ${issue.stateId}]`
      return `${issue.identifier}  ${singleLine(issue.title)}${state}`
    })
  )
}

export function formatMiotsuCommentsResult(result: MiotsuIssueCommentsResult): string {
  if (!result.ok) {
    return ''
  }
  return redactMiotsuAttachmentUrls(formatMiotsuPage(result.page, formatMiotsuComment))
}

export function formatMiotsuContext(result: { ok: true; context: MiotsuAgentContext }): string {
  const context = result.context
  const states =
    context.project === null
      ? 'unavailable'
      : context.project.states.map((state) => `${state.name} (${state.id})`).join(', ') || 'none'
  return redactMiotsuAttachmentUrls(
    [
      `${context.issue.identifier} — ${singleLine(context.issue.title)}`,
      `  id: ${context.issue.id}`,
      `  project: ${context.issue.projectId}`,
      `  state: ${context.issue.stateId}`,
      `  states: ${states}`,
      `  comments: ${context.commentCount}${context.commentsNextCursor === null ? '' : ' (more available)'}`,
      `  attachments: ${context.attachments.length}`,
      `  requests: ${context.requests}/${context.requestBudget}`,
      ...(context.truncated ? ['  truncated: yes'] : []),
      ...context.notices.map((notice) => `  notice: ${notice}`)
    ].join('\n')
  )
}

function formatMiotsuIssue(issue: MiotsuIssue): string {
  return [
    `${issue.identifier} — ${singleLine(issue.title)}`,
    `  id: ${issue.id}`,
    `  project: ${issue.projectId}`,
    `  project ref: ${issue.projectRef ?? issue.projectKey ?? 'not available'}`,
    `  state: ${issue.stateId}`,
    `  version: ${issue.version}`,
    `  web: ${issue.webUrl ?? 'not available'}`,
    `  labels: ${issue.labelIds.length}, links: ${issue.links.length}, pull requests: ${issue.pullRequests.length}, attachments: ${issue.attachments.length}`,
    '',
    issue.description
  ].join('\n')
}

function formatMiotsuComment(comment: MiotsuComment): string {
  const body = comment.deleted ? '[deleted]' : comment.body
  return `${comment.author.name} at ${comment.createdAt}\n${body}`
}

function formatMiotsuPage<T>(page: MiotsuPage<T>, format: (value: T) => string): string {
  const body = page.items.length === 0 ? 'No items.' : page.items.map(format).join('\n\n')
  const footer = [
    ...(page.truncated
      ? ['Scan stopped at the request cap; narrow the filters or raise the cap.']
      : []),
    ...(page.duplicatesSkipped > 0 ? [`${page.duplicatesSkipped} duplicate item(s) skipped.`] : []),
    ...(page.nextCursor === null ? [] : [`next cursor: ${page.nextCursor}`])
  ]
  return [body, ...footer].join('\n\n')
}

function singleLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ')
}
