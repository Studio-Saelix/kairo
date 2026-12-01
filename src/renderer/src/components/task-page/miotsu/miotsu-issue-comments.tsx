import { LoaderCircle, Send } from 'lucide-react'
import type { MiotsuComment } from '../../../../../shared/miotsu/miotsu-issue-types'
import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { formatUiRelativeTimeFromDate } from '@/i18n/relative-time-format'
import { hasBoundedCommentBodyText } from '@/lib/source-control/review/comments/comment-body-submit-state'

export function MiotsuIssueComments({
  canComment,
  canRead,
  commentBlockedReason,
  commentDraft,
  commentError,
  commentSubmitting,
  comments,
  commentsError,
  commentsLoading,
  onChangeDraft,
  onRetry,
  onSubmit,
  readBlockedReason
}: {
  canComment: boolean
  canRead: boolean
  commentBlockedReason: string | null
  commentDraft: string
  commentError: string | null
  commentSubmitting: boolean
  comments: readonly MiotsuComment[]
  commentsError: string | null
  commentsLoading: boolean
  onChangeDraft: (value: string) => void
  onRetry: () => void
  onSubmit: () => void
  readBlockedReason: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  return (
    <section className="px-4 py-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="text-[13px] font-medium text-foreground">
            {t('taskPage.miotsu.comments', 'Comments')}
          </span>
          {comments.length > 0 ? (
            <span className="text-[12px] text-muted-foreground">{comments.length}</span>
          ) : null}
          {commentsLoading ? (
            <LoaderCircle className="size-3 animate-spin text-muted-foreground" />
          ) : null}
        </div>
        {commentsError ? (
          <Button variant="outline" size="xs" onClick={onRetry}>
            {t('taskPage.miotsu.retryComments', 'Retry comments')}
          </Button>
        ) : null}
      </div>
      {!canRead ? (
        <p className="text-xs text-muted-foreground">{readBlockedReason}</p>
      ) : commentsError ? (
        <p className="text-xs text-destructive">{commentsError}</p>
      ) : comments.length === 0 && !commentsLoading ? (
        <p className="text-xs text-muted-foreground">
          {t('taskPage.miotsu.noComments', 'No comments yet.')}
        </p>
      ) : (
        <ul className="space-y-3">
          {comments.map((comment) => (
            <li
              key={comment.id}
              className="rounded-md border border-border/50 bg-muted/30 px-3 py-2"
            >
              <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                <span className="truncate font-medium text-foreground">{comment.author.name}</span>
                <span>
                  {formatUiRelativeTimeFromDate(comment.createdAt, undefined, intlLocale)}
                </span>
              </div>
              <p className="mt-1 whitespace-pre-wrap text-[13px] leading-relaxed text-foreground">
                {comment.body}
              </p>
            </li>
          ))}
        </ul>
      )}
      {canComment ? (
        <div className="mt-3">
          <textarea
            value={commentDraft}
            onChange={(event) => onChangeDraft(event.target.value)}
            rows={3}
            className="w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 text-[13px] outline-none focus-visible:ring-1 focus-visible:ring-ring"
            placeholder={t('taskPage.miotsu.commentPlaceholder', 'Write a comment…')}
            aria-label={t('taskPage.miotsu.commentPlaceholder', 'Write a comment…')}
          />
          {commentError ? (
            <p className="mt-1 text-[11px] text-destructive">{commentError}</p>
          ) : null}
          <div className="mt-2 flex justify-end">
            <Button
              size="sm"
              onClick={onSubmit}
              disabled={commentSubmitting || !hasBoundedCommentBodyText(commentDraft)}
            >
              {commentSubmitting ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <Send className="size-3.5" />
              )}
              {t('taskPage.miotsu.commentSend', 'Comment')}
            </Button>
          </div>
        </div>
      ) : (
        <p className="mt-3 text-xs text-muted-foreground">{commentBlockedReason}</p>
      )}
    </section>
  )
}
