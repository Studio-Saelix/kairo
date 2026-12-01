import { AlertTriangle, LoaderCircle } from 'lucide-react'
import type {
  MiotsuIssue,
  MiotsuProjectCatalog
} from '../../../../../shared/miotsu/miotsu-issue-types'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'

export type MiotsuTransitionConflict = Readonly<{
  toStateId: string
  version: number
  stateId: string
}>

export function MiotsuIssueTransitionControl({
  allowed,
  blockedReason,
  conflict,
  displayed,
  error,
  pending,
  project,
  onChangeState,
  onDismissConflict,
  onRetryConflict
}: {
  allowed: boolean
  blockedReason: string | null
  conflict: MiotsuTransitionConflict | null
  displayed: MiotsuIssue
  error: string | null
  pending: boolean
  project: MiotsuProjectCatalog | null
  onChangeState: (stateId: string) => void
  onDismissConflict: () => void
  onRetryConflict: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const states = project?.states ?? []
  const current = states.find((state) => state.id === displayed.stateId)
  const conflictState = conflict
    ? (states.find((state) => state.id === conflict.stateId)?.name ?? conflict.stateId)
    : null
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Select
        value={displayed.stateId}
        onValueChange={onChangeState}
        disabled={!allowed || pending || states.length === 0}
      >
        <SelectTrigger
          size="xs"
          className="max-w-48 min-w-0"
          aria-label={t('taskPage.miotsu.state', 'State')}
          title={blockedReason ?? undefined}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {states.map((state) => (
            <SelectItem key={state.id} value={state.id}>
              {state.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {!allowed && blockedReason ? (
        <span className="truncate text-[10px] text-muted-foreground" title={blockedReason}>
          {blockedReason}
        </span>
      ) : current === undefined ? (
        <span className="truncate text-[10px] text-muted-foreground" title={displayed.stateId}>
          {t('taskPage.miotsu.stateUnknown', 'State {{stateId}}', { stateId: displayed.stateId })}
        </span>
      ) : null}
      {pending ? (
        <span className="inline-flex items-center gap-1 text-[10px] text-muted-foreground">
          <LoaderCircle className="size-2.5 animate-spin" />
          {t('taskPage.miotsu.transitionPending', 'Changing state…')}
        </span>
      ) : null}
      {error ? <span className="text-[10px] text-destructive">{error}</span> : null}
      {conflict ? (
        <div
          role="alert"
          className="mt-1 rounded-md border border-status-warning-border bg-status-warning-background px-2.5 py-2 text-[11px] text-status-warning"
        >
          <div className="flex items-start gap-1.5">
            <AlertTriangle className="mt-0.5 size-3 shrink-0" />
            <p className="min-w-0 flex-1">
              {t(
                'taskPage.miotsu.conflict',
                'This issue changed since you read it. It is now {{state}} (version {{version}}). Nothing was overwritten.',
                { state: conflictState ?? conflict.stateId, version: conflict.version }
              )}
            </p>
          </div>
          <div className="mt-1.5 flex flex-wrap gap-1.5 pl-4.5">
            <Button variant="outline" size="xs" onClick={onRetryConflict} disabled={pending}>
              {t('taskPage.miotsu.conflictRetry', 'Retry with version {{version}}', {
                version: conflict.version
              })}
            </Button>
            <Button variant="ghost" size="xs" onClick={onDismissConflict} disabled={pending}>
              {t('taskPage.miotsu.conflictDismiss', 'Dismiss')}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
