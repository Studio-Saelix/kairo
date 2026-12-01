import { ExternalLink, Link2, LoaderCircle, Paperclip, RefreshCw, X } from 'lucide-react'
import type {
  MiotsuComment,
  MiotsuIssue,
  MiotsuProjectCatalog
} from '../../../../../shared/miotsu/miotsu-issue-types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { formatUiRelativeTimeFromDate } from '@/i18n/relative-time-format'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { MiotsuIssueComments } from './miotsu-issue-comments'
import {
  MiotsuIssueTransitionControl,
  type MiotsuTransitionConflict
} from './miotsu-issue-transition-control'
import { miotsuLabelName, miotsuStateName } from './miotsu-issue-list'

export function MiotsuIssueWorkspaceContent({
  commentAllowed,
  commentBlockedReason,
  commentDraft,
  commentError,
  commentSubmitting,
  comments,
  commentsAllowed,
  commentsBlockedReason,
  commentsError,
  commentsLoading,
  conflict,
  displayed,
  error,
  linkAllowed,
  linkBlockedReason,
  loading,
  onChangeState,
  onClose,
  onDismissConflict,
  onLinkPullRequest,
  onRefresh,
  onRetryComments,
  onRetryConflict,
  onSubmitComment,
  onUnlinkPullRequest,
  prError,
  prPending,
  prUrl,
  project,
  setCommentDraft,
  setPrUrl,
  transitionAllowed,
  transitionBlockedReason,
  transitionError,
  transitionPending
}: {
  commentAllowed: boolean
  commentBlockedReason: string | null
  commentDraft: string
  commentError: string | null
  commentSubmitting: boolean
  comments: readonly MiotsuComment[]
  commentsAllowed: boolean
  commentsBlockedReason: string | null
  commentsError: string | null
  commentsLoading: boolean
  conflict: MiotsuTransitionConflict | null
  displayed: MiotsuIssue
  error: string | null
  linkAllowed: boolean
  linkBlockedReason: string | null
  loading: boolean
  onChangeState: (stateId: string) => void
  onClose: () => void
  onDismissConflict: () => void
  onLinkPullRequest: () => void
  onRefresh: () => void
  onRetryComments: () => void
  onRetryConflict: () => void
  onSubmitComment: () => void
  onUnlinkPullRequest: (linkId: string) => void
  prError: string | null
  prPending: boolean
  prUrl: string
  project: MiotsuProjectCatalog | null
  setCommentDraft: (value: string) => void
  setPrUrl: (value: string) => void
  transitionAllowed: boolean
  transitionBlockedReason: string | null
  transitionError: string | null
  transitionPending: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
      <header className="flex-none border-b border-border/50 bg-muted/30 px-4 py-3">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
              <span className="font-mono">{displayed.identifier}</span>
              <span>{project?.key ?? displayed.projectKey ?? displayed.projectRef}</span>
              <span>
                {t('taskPage.miotsu.version', 'Version {{version}}', {
                  version: displayed.version
                })}
              </span>
              <span>
                {formatUiRelativeTimeFromDate(displayed.updatedAt, undefined, intlLocale)}
              </span>
              {loading ? <LoaderCircle className="size-3 animate-spin" /> : null}
            </div>
            <h2 className="mt-1 text-[20px] font-semibold leading-tight text-foreground">
              {displayed.title}
            </h2>
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onRefresh}
            aria-label={t('taskPage.miotsu.refresh', 'Refresh Miotsu issue')}
            title={t('taskPage.miotsu.refresh', 'Refresh Miotsu issue')}
          >
            <RefreshCw className="size-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onClose}
            aria-label={t('taskPage.miotsu.close', 'Close Miotsu issue')}
            title={t('taskPage.miotsu.close', 'Close Miotsu issue')}
          >
            <X className="size-4" />
          </Button>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border/60 px-4 py-2.5">
        <MiotsuIssueTransitionControl
          key={`${displayed.id}:${displayed.version}`}
          allowed={transitionAllowed}
          blockedReason={transitionBlockedReason}
          conflict={conflict}
          displayed={displayed}
          error={transitionError}
          pending={transitionPending}
          project={project}
          onChangeState={onChangeState}
          onDismissConflict={onDismissConflict}
          onRetryConflict={onRetryConflict}
        />
        <span className="text-[11px] text-muted-foreground">
          {t('taskPage.miotsu.assignee', 'Assignee')}: {displayed.assigneeUserId ?? '—'}
        </span>
        <span className="text-[11px] text-muted-foreground">
          {t('taskPage.miotsu.priority', 'Priority')}: {displayed.priority ?? '—'}
        </span>
        <span className="text-[11px] text-muted-foreground">
          {miotsuStateName(project, displayed.stateId) ?? displayed.stateId}
        </span>
        {displayed.labelIds.length > 0 ? (
          <span className="flex flex-wrap items-center gap-1">
            {displayed.labelIds.map((labelId) => (
              <span
                key={labelId}
                className="rounded-sm border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground"
              >
                {miotsuLabelName(project, labelId)}
              </span>
            ))}
          </span>
        ) : null}
      </div>

      {error ? (
        <div
          role="alert"
          className="border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-xs text-destructive"
        >
          {error}
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek">
        <section className="border-b border-border/40 px-4 py-4">
          {displayed.description.trim() ? (
            <p className="whitespace-pre-wrap text-[14px] leading-relaxed text-foreground">
              {displayed.description}
            </p>
          ) : (
            <p className="text-sm italic text-muted-foreground">
              {t('taskPage.miotsu.noDescription', 'No description provided.')}
            </p>
          )}
        </section>

        <section className="border-b border-border/40 px-4 py-4">
          <div className="mb-2 flex items-center gap-2">
            <Link2 className="size-3.5 text-muted-foreground" />
            <span className="text-[13px] font-medium text-foreground">
              {t('taskPage.miotsu.links', 'Links')}
            </span>
          </div>
          {displayed.links.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t('taskPage.miotsu.noLinks', 'No linked issues.')}
            </p>
          ) : (
            <ul className="flex flex-wrap gap-1.5">
              {displayed.links.map((link) => (
                <li
                  key={link.id}
                  className="rounded-sm border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground"
                >
                  {link.kind} · {link.targetIssueId}
                </li>
              ))}
            </ul>
          )}

          <div className="mt-4 mb-2 flex items-center justify-between gap-2">
            <span className="text-[13px] font-medium text-foreground">
              {t('taskPage.miotsu.pullRequests', 'Pull requests')}
            </span>
            <span
              className="text-[10px] text-muted-foreground"
              title={linkBlockedReason ?? undefined}
            >
              {linkAllowed
                ? t('taskPage.miotsu.linkPrHint', 'Paste an HTTPS pull-request URL')
                : linkBlockedReason}
            </span>
          </div>
          {displayed.pullRequests.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t('taskPage.miotsu.noPullRequests', 'No pull requests linked.')}
            </p>
          ) : (
            <ul className="space-y-1.5">
              {displayed.pullRequests.map((pullRequest) => (
                <li key={pullRequest.id} className="flex items-center gap-2 text-[12px]">
                  <span className="min-w-0 flex-1 truncate">
                    {pullRequest.title ?? pullRequest.url ?? pullRequest.id}
                  </span>
                  <span className="shrink-0 text-[10px] uppercase text-muted-foreground">
                    {pullRequest.state}
                  </span>
                  {pullRequest.url ? (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('taskPage.miotsu.openPullRequest', 'Open pull request')}
                      title={t('taskPage.miotsu.openPullRequest', 'Open pull request')}
                      onClick={(event) => {
                        if (pullRequest.url) {
                          openAppHttpLink(pullRequest.url, { event, destination: 'system' })
                        }
                      }}
                    >
                      <ExternalLink className="size-3.5" />
                    </Button>
                  ) : null}
                  {linkAllowed ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={prPending}
                      onClick={() => onUnlinkPullRequest(pullRequest.id)}
                    >
                      {t('taskPage.miotsu.unlinkPr', 'Unlink')}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {linkAllowed ? (
            <div className="mt-2 flex gap-2">
              <Input
                value={prUrl}
                onChange={(event) => setPrUrl(event.target.value)}
                placeholder={t('taskPage.miotsu.prUrlPlaceholder', 'Paste a pull-request URL')}
                density="compact"
                aria-label={t('taskPage.miotsu.prUrl', 'Pull-request URL')}
              />
              <Button
                variant="outline"
                size="sm"
                onClick={onLinkPullRequest}
                disabled={prPending || prUrl.trim().length === 0}
              >
                {t('taskPage.miotsu.linkPr', 'Link')}
              </Button>
            </div>
          ) : null}
          {prError ? <p className="mt-1 text-[11px] text-destructive">{prError}</p> : null}
        </section>

        <section className="border-b border-border/40 px-4 py-4">
          <div className="mb-2 flex items-center gap-2">
            <Paperclip className="size-3.5 text-muted-foreground" />
            <span className="text-[13px] font-medium text-foreground">
              {t('taskPage.miotsu.attachments', 'Attachments')}
            </span>
          </div>
          {displayed.attachments.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t('taskPage.miotsu.noAttachments', 'No attachments.')}
            </p>
          ) : (
            <ul className="space-y-1 text-[12px] text-muted-foreground">
              {displayed.attachments.map((attachment) => (
                <li key={attachment.id} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-foreground">
                    {attachment.filename}
                  </span>
                  <span>{attachment.contentType}</span>
                  <span>{formatBytes(attachment.sizeBytes)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <MiotsuIssueComments
          canComment={commentAllowed}
          canRead={commentsAllowed}
          commentBlockedReason={commentBlockedReason}
          commentDraft={commentDraft}
          commentError={commentError}
          commentSubmitting={commentSubmitting}
          comments={comments}
          commentsError={commentsError}
          commentsLoading={commentsLoading}
          onChangeDraft={setCommentDraft}
          onRetry={onRetryComments}
          onSubmit={onSubmitComment}
          readBlockedReason={commentsBlockedReason}
        />
      </div>
    </div>
  )
}

function formatBytes(value: number): string {
  if (value < 1024) {
    return `${value} B`
  }
  if (value < 1024 * 1024) {
    return `${(value / 1024).toFixed(1)} KB`
  }
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}
