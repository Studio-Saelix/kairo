import type {
  MiotsuPushHealthState,
  MiotsuPushStatus
} from '../../../../../shared/miotsu/miotsu-push-types'
import { useTranslate } from '@/i18n/use-translate'

const TONE: Record<MiotsuPushHealthState, string> = {
  connected: 'bg-status-success',
  connecting: 'bg-status-warning',
  reconnecting: 'bg-status-warning',
  offline: 'bg-destructive',
  unavailable: 'bg-muted-foreground',
  disabled: 'bg-muted-foreground',
  stopped: 'bg-muted-foreground'
}

const LABEL: Record<MiotsuPushHealthState, string> = {
  connected: 'Miotsu delivery: connected',
  connecting: 'Miotsu delivery: connecting',
  reconnecting: 'Miotsu delivery: reconnecting',
  offline: 'Miotsu delivery: offline',
  unavailable: 'Miotsu delivery: unavailable',
  disabled: 'Miotsu delivery: off',
  stopped: 'Miotsu delivery: stopped'
}

/** Connection health for push. It reads the main process status and never a token or local path. */
export function MiotsuPushHealthLine({
  status
}: {
  status: MiotsuPushStatus | null
}): React.JSX.Element | null {
  const t = useTranslate()
  if (status === null) {
    return null
  }
  return (
    <div className="flex flex-col gap-1 rounded-md border border-border/60 bg-muted/20 px-3 py-2">
      <div className="flex items-center gap-2 text-xs">
        <span
          className={`size-1.5 shrink-0 rounded-full ${TONE[status.state]}`}
          aria-hidden="true"
        />
        <span className="font-medium text-foreground">
          {t(`settings.integrations.miotsu.push.${status.state}`, LABEL[status.state])}
        </span>
        <span className="min-w-0 truncate text-muted-foreground">
          {t(
            'settings.integrations.miotsu.push.registeredAs',
            'This computer is registered as {{name}}.',
            { name: status.displayName }
          )}
        </span>
      </div>
      {status.message !== null ? (
        <p className="text-[11px] text-muted-foreground">{status.message}</p>
      ) : null}
    </div>
  )
}
