import { ArrowUpRight, LoaderCircle, Paperclip, Tag } from 'lucide-react'
import type {
  MiotsuIssue,
  MiotsuProjectCatalog
} from '../../../../../shared/miotsu/miotsu-issue-types'
import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { formatUiRelativeTimeFromDate } from '@/i18n/relative-time-format'
import { cn } from '@/lib/class-names'

export function miotsuStateName(
  project: MiotsuProjectCatalog | null,
  stateId: string | null | undefined
): string | null {
  if (!stateId) {
    return null
  }
  return project?.states.find((state) => state.id === stateId)?.name ?? null
}

export function miotsuLabelName(project: MiotsuProjectCatalog | null, labelId: string): string {
  return project?.labels.find((label) => label.id === labelId)?.name ?? labelId
}

export function MiotsuIssueRow({
  issue,
  project,
  selected,
  onOpen
}: {
  issue: MiotsuIssue
  project: MiotsuProjectCatalog | null
  selected: boolean
  onOpen: (issue: MiotsuIssue) => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const state = miotsuStateName(project, issue.stateId) ?? issue.stateId
  const labels = issue.labelIds.slice(0, 3).map((labelId) => miotsuLabelName(project, labelId))
  return (
    <button
      type="button"
      onClick={() => onOpen(issue)}
      aria-current={selected ? 'true' : undefined}
      data-current={selected ? 'true' : undefined}
      className={cn(
        'group/row flex w-full min-h-12 items-start gap-3 px-(--rail-page-gutter) py-2.5 text-left transition hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
        selected && 'bg-accent'
      )}
    >
      <span className="w-16 shrink-0 truncate pt-0.5 font-mono text-[11px] text-muted-foreground">
        {issue.identifier}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate text-[13px] font-medium text-foreground">
            {issue.title}
          </span>
          {issue.archived ? (
            <span className="shrink-0 rounded-sm border border-border px-1 text-[10px] text-muted-foreground">
              {t('taskPage.miotsu.archived', 'Archived')}
            </span>
          ) : null}
        </span>
        <span className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-muted-foreground">
          <span className="truncate">{state}</span>
          {issue.assigneeUserId ? <span>@{issue.assigneeUserId}</span> : null}
          {labels.map((label) => (
            <span key={label} className="inline-flex items-center gap-0.5">
              <Tag className="size-2.5" />
              {label}
            </span>
          ))}
          {issue.pullRequests.length > 0 ? (
            <span
              className="inline-flex items-center gap-0.5"
              title={t('taskPage.miotsu.pullRequests', 'Pull requests')}
            >
              <ArrowUpRight className="size-2.5" />
              {issue.pullRequests.length}
            </span>
          ) : null}
          {issue.attachments.length > 0 ? (
            <span
              className="inline-flex items-center gap-0.5"
              title={t('taskPage.miotsu.attachments', 'Attachments')}
            >
              <Paperclip className="size-2.5" />
              {issue.attachments.length}
            </span>
          ) : null}
          <span>{formatUiRelativeTimeFromDate(issue.updatedAt, undefined, intlLocale)}</span>
        </span>
      </span>
    </button>
  )
}

export function MiotsuIssueList({
  error,
  loading,
  loadingMore,
  nextCursor,
  truncated,
  issues,
  project,
  selectedIssue,
  onLoadMore,
  onOpen,
  onRetry
}: {
  error: string | null
  loading: boolean
  loadingMore: boolean
  nextCursor: string | null
  truncated: boolean
  issues: readonly MiotsuIssue[]
  project: MiotsuProjectCatalog | null
  selectedIssue: MiotsuIssue | null
  onLoadMore: () => void
  onOpen: (issue: MiotsuIssue) => void
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  if (loading && issues.length === 0) {
    return (
      <div className="divide-y divide-border/50" aria-busy="true">
        {Array.from({ length: 6 }).map((_, index) => (
          <div key={index} className="px-(--rail-page-gutter) py-3">
            <div className="h-4 w-4/5 animate-pulse rounded bg-muted/70" />
            <div className="mt-2 h-3 w-3/5 animate-pulse rounded bg-muted/60" />
          </div>
        ))}
      </div>
    )
  }
  if (error) {
    return (
      <div
        role="alert"
        className="mx-4 my-4 flex items-center gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
      >
        <span className="min-w-0 flex-1">{error}</span>
        <Button variant="outline" size="xs" onClick={onRetry}>
          {t('taskPage.miotsu.retry', 'Retry')}
        </Button>
      </div>
    )
  }
  if (issues.length === 0) {
    return (
      <div className="px-4 py-10 text-center">
        <p className="text-sm font-medium text-foreground">
          {t('taskPage.miotsu.emptyTitle', 'No Miotsu issues found')}
        </p>
        <p className="mt-2 text-sm text-muted-foreground">
          {t('taskPage.miotsu.emptyBody', 'Try another project or filter.')}
        </p>
      </div>
    )
  }
  return (
    <div>
      {issues.map((issue) => (
        <MiotsuIssueRow
          key={issue.id}
          issue={issue}
          project={project}
          selected={selectedIssue?.id === issue.id}
          onOpen={onOpen}
        />
      ))}
      {nextCursor !== null ? (
        <div className="flex justify-center px-4 py-3">
          <Button variant="outline" size="sm" onClick={onLoadMore} disabled={loadingMore}>
            {loadingMore ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
            {t('taskPage.miotsu.loadMore', 'Load more')}
          </Button>
        </div>
      ) : null}
      {truncated ? (
        <p className="px-4 py-2 text-center text-[11px] text-muted-foreground">
          {t(
            'taskPage.miotsu.truncated',
            'Miotsu returned more issues than this page loads at once. Narrow the filters to see the rest.'
          )}
        </p>
      ) : null}
    </div>
  )
}
