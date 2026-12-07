import { ClipboardList, LoaderCircle } from 'lucide-react'
import type {
  MiotsuObjectiveRecord,
  MiotsuObjectiveStatus
} from '../../../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuPushReceivedObjective } from '../../../../../shared/miotsu/miotsu-push-types'
import type {
  MiotsuBuildPhase,
  MiotsuBuildStatus
} from '../../../../../shared/miotsu/miotsu-build-types'
import { useAppStore } from '@/store'
import { mergeMiotsuObjectiveRows, type MiotsuObjectiveDelivery } from './miotsu-objective-rows'
import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { formatUiRelativeTimeFromDate } from '@/i18n/relative-time-format'
import { cn } from '@/lib/class-names'

const BUILD_TONE: Record<MiotsuBuildPhase, string> = {
  waiting: 'border-border bg-muted text-muted-foreground',
  starting: 'border-status-warning-border bg-status-warning-background text-status-warning',
  running: 'border-status-success-border bg-status-success-background text-status-success',
  stopping: 'border-status-warning-border bg-status-warning-background text-status-warning',
  blocked: 'border-destructive/30 bg-destructive/10 text-destructive'
}

const STATUS_TONE: Record<MiotsuObjectiveStatus, string> = {
  available: 'border-border bg-muted text-foreground',
  claimed: 'border-status-warning-border bg-status-warning-background text-status-warning',
  executing: 'border-status-warning-border bg-status-warning-background text-status-warning',
  stale: 'border-status-warning-border bg-status-warning-background text-status-warning',
  completed: 'border-status-success-border bg-status-success-background text-status-success',
  failed: 'border-destructive/30 bg-destructive/10 text-destructive',
  cancelled: 'border-border bg-muted text-muted-foreground'
}

/**
 * Read-only objectives from Miotsu above the issue list. K1 lists through the existing objective
 * services; K3 also shows what the push stream recorded, without starting anything.
 */
export function MiotsuObjectiveList({
  objectives,
  received,
  builds,
  delivery,
  loading,
  error,
  onRetry
}: {
  objectives: readonly MiotsuObjectiveRecord[]
  received: readonly MiotsuPushReceivedObjective[]
  builds: readonly MiotsuBuildStatus[]
  delivery: MiotsuObjectiveDelivery | null
  loading: boolean
  error: string | null
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const { listed, delivered } = mergeMiotsuObjectiveRows(objectives, received, builds, delivery)

  return (
    <section
      aria-label={t('taskPage.miotsu.objectives.title', 'Objectives from Miotsu')}
      data-miotsu-objectives=""
      className="border-b border-border/60"
    >
      <div className="flex items-center gap-2 px-(--rail-page-gutter) pt-3 pb-1">
        <ClipboardList className="size-3.5 text-muted-foreground" />
        <h2 className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
          {t('taskPage.miotsu.objectives.title', 'Objectives from Miotsu')}
        </h2>
        {loading ? <LoaderCircle className="size-3 animate-spin text-muted-foreground" /> : null}
      </div>
      {error !== null ? (
        <div
          role="alert"
          className="mx-4 mb-2 flex items-center gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          <span className="min-w-0 flex-1">{error}</span>
          <Button variant="outline" size="xs" onClick={onRetry}>
            {t('taskPage.miotsu.retry', 'Retry')}
          </Button>
        </div>
      ) : null}
      {objectives.length === 0 && delivered.length === 0 && !loading && error === null ? (
        <p className="px-(--rail-page-gutter) pb-3 text-xs text-muted-foreground">
          {t(
            'taskPage.miotsu.objectives.empty',
            'No objectives from Miotsu yet. A build sent from Miotsu appears here.'
          )}
        </p>
      ) : null}
      <div className="pb-1">
        {listed.map(({ objective, pushed, build, addressee }) => (
          <ObjectiveRow
            key={objective.objectiveId}
            outcome={objective.desiredOutcome}
            status={objective.status}
            build={build}
            identifier={objectiveIdentifier(objective)}
            repository={objective.repositories[0]?.repositoryRef ?? null}
            addressee={addressee}
            meta={`${t('taskPage.miotsu.objectives.revision', 'revision {{revision}}', { revision: objective.revision })} · ${formatUiRelativeTimeFromDate(objective.updatedAt, undefined, intlLocale)}`}
            source={pushed?.source ?? null}
          />
        ))}
        {delivered.map(({ objective, build, addressee }) => (
          <ObjectiveRow
            key={`delivered-${objective.objectiveId}`}
            outcome={objective.objectiveId}
            status={objective.status}
            build={build}
            identifier={
              objective.issueRefs.length > 0 ? `#${objective.issueRefs.join(', #')}` : null
            }
            repository={objective.repository}
            addressee={addressee}
            meta={`${t('taskPage.miotsu.objectives.delivered', 'Delivered')} · ${formatUiRelativeTimeFromDate(objective.receivedAt, undefined, intlLocale)}`}
            source={objective.source}
          />
        ))}
      </div>
    </section>
  )
}

function ObjectiveRow({
  outcome,
  status,
  build,
  identifier,
  repository,
  addressee,
  meta,
  source
}: {
  outcome: string
  status: MiotsuObjectiveStatus
  build: MiotsuBuildStatus | null
  identifier: string | null
  repository: string | null
  addressee: string | null
  meta: string
  source: 'stream' | 'reset' | null
}): React.JSX.Element {
  const t = useTranslate()
  const setActiveWorktree = useAppStore((state) => state.setActiveWorktree)
  return (
    <div className="flex min-h-12 items-start gap-3 px-(--rail-page-gutter) py-2.5">
      <span className="w-16 shrink-0 truncate pt-0.5 font-mono text-2xs text-muted-foreground">
        {identifier ?? t('taskPage.miotsu.objectives.fallback', 'objective')}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate text-[13px] font-medium text-foreground">
            {outcome}
          </span>
          <span className={cn('shrink-0 rounded-sm border px-1 text-3xs', STATUS_TONE[status])}>
            {statusLabel(t, status)}
          </span>
          {build !== null ? (
            <span
              className={cn('shrink-0 rounded-sm border px-1 text-3xs', BUILD_TONE[build.phase])}
            >
              {buildLabel(t, build.phase)}
            </span>
          ) : null}
          {source !== null ? (
            <span className="shrink-0 rounded-sm border border-border px-1 text-3xs text-muted-foreground">
              {t('taskPage.miotsu.objectives.byPush', 'By push')}
            </span>
          ) : null}
        </span>
        <span className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-2xs text-muted-foreground">
          {repository !== null ? <span className="truncate">{repository}</span> : null}
          {addressee !== null ? (
            <span className="inline-flex items-center gap-0.5">
              {t('taskPage.miotsu.objectives.addressedTo', 'Addressed to {{name}}', {
                name: addressee
              })}
            </span>
          ) : null}
          <span>{meta}</span>
          {build?.workspaceId ? (
            <Button
              variant="link-quiet"
              size="inlineText"
              onClick={() => setActiveWorktree(build.workspaceId)}
            >
              {t('taskPage.miotsu.objectives.openWorkspace', 'Open workspace')}
            </Button>
          ) : null}
        </span>
        {build !== null &&
        build.reason !== null &&
        (build.phase === 'blocked' || build.phase === 'stopping') ? (
          <span className="mt-1 block text-2xs text-status-warning">{build.reason}</span>
        ) : null}
      </span>
    </div>
  )
}

function objectiveIdentifier(objective: MiotsuObjectiveRecord): string | null {
  const identifiers = objective.document.targets
    .map((target) => target.identifier)
    .filter((identifier) => identifier.length > 0)
  return identifiers.length > 0 ? identifiers.join(', ') : null
}

function buildLabel(t: Translate, phase: MiotsuBuildPhase): string {
  switch (phase) {
    case 'waiting':
      return t('taskPage.miotsu.objectives.build.waiting', 'Waiting')
    case 'starting':
      return t('taskPage.miotsu.objectives.build.starting', 'Starting')
    case 'running':
      return t('taskPage.miotsu.objectives.build.running', 'Running')
    case 'stopping':
      return t('taskPage.miotsu.objectives.build.stopping', 'Stopping')
    case 'blocked':
      return t('taskPage.miotsu.objectives.build.blocked', 'Blocked')
  }
}

function statusLabel(t: Translate, status: MiotsuObjectiveStatus): string {
  switch (status) {
    case 'available':
      return t('taskPage.miotsu.objectives.status.available', 'Available')
    case 'claimed':
      return t('taskPage.miotsu.objectives.status.claimed', 'Claimed')
    case 'executing':
      return t('taskPage.miotsu.objectives.status.executing', 'Executing')
    case 'stale':
      return t('taskPage.miotsu.objectives.status.stale', 'Stale')
    case 'completed':
      return t('taskPage.miotsu.objectives.status.completed', 'Completed')
    case 'failed':
      return t('taskPage.miotsu.objectives.status.failed', 'Failed')
    case 'cancelled':
      return t('taskPage.miotsu.objectives.status.cancelled', 'Cancelled')
  }
}
