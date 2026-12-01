import type {
  MiotsuCommentWriteResult,
  MiotsuIssueWriteResult,
  MiotsuPullRequestLinkResult,
  MiotsuPullRequestUnlinkResult
} from '../../shared/miotsu/miotsu-write-types'
import { redactMiotsuAttachmentUrls } from '../../shared/miotsu/miotsu-text-redaction'

export function formatMiotsuIssueWriteResult(result: MiotsuIssueWriteResult): string {
  if (!result.ok) {
    return ''
  }
  const issue = result.issue
  return redactMiotsuAttachmentUrls(
    [
      `${issue.identifier} — ${singleLine(issue.title)}`,
      `  id: ${issue.id}`,
      `  state: ${issue.stateId}`,
      `  version: ${issue.version}`
    ].join('\n')
  )
}

export function formatMiotsuCommentWriteResult(result: MiotsuCommentWriteResult): string {
  if (!result.ok) {
    return ''
  }
  const comment = result.comment
  return redactMiotsuAttachmentUrls(
    [`comment ${comment.id} on issue ${comment.issueId}`, singleLine(comment.body)].join('\n')
  )
}

export function formatMiotsuPullRequestLinkResult(result: MiotsuPullRequestLinkResult): string {
  if (!result.ok) {
    return ''
  }
  const pullRequest = result.pullRequest
  const state = result.created ? 'Linked' : 'Already linked'
  return redactMiotsuAttachmentUrls(
    [
      `${state} ${pullRequest.url ?? '[untrusted URL]'}`,
      `  id: ${pullRequest.id}`,
      `  provider: ${pullRequest.provider ?? 'unknown'}`,
      `  state: ${pullRequest.state}`
    ].join('\n')
  )
}

export function formatMiotsuPullRequestUnlinkResult(result: MiotsuPullRequestUnlinkResult): string {
  return result.ok ? 'Unlinked the pull-request link.' : ''
}

function singleLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ')
}
