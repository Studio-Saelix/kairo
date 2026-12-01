import { AlertCircle, ExternalLink, RefreshCw } from 'lucide-react'
import type { MiotsuCredentialError } from '../../../../../shared/miotsu/miotsu-credential-types'
import { MiotsuIcon } from '@/components/icons/MiotsuIcon'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

export function MiotsuUnavailable({
  actionError,
  canManageTokens,
  canVerify,
  error,
  tokenState,
  onManageTokens,
  onOpenSettings,
  onRefresh,
  onVerify
}: {
  actionError: string | null
  canManageTokens: boolean
  canVerify: boolean
  error: MiotsuCredentialError | null
  tokenState: 'connected' | 'rejected' | 'expired' | 'missing' | null
  onManageTokens: () => void
  onOpenSettings: () => void
  onRefresh: () => void
  onVerify: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const title =
    tokenState === 'missing'
      ? t('taskPage.miotsu.tokenMissing', 'Kairo has no saved Miotsu token')
      : tokenState === 'expired'
        ? t('taskPage.miotsu.tokenExpired', 'This Miotsu token has expired')
        : tokenState === 'rejected'
          ? t('taskPage.miotsu.tokenRejected', 'Miotsu rejected this token')
          : error?.code === 'forbidden'
            ? t('taskPage.miotsu.forbidden', 'Miotsu denied access to this project')
            : error?.code === 'insufficient_scope'
              ? t('taskPage.miotsu.missingScope', 'This token is missing a Miotsu scope')
              : t('taskPage.miotsu.notConnected', 'Miotsu is not connected')
  return (
    <div className="mt-4 flex flex-col items-center justify-center rounded-md border border-border/50 bg-muted/50 px-6 py-14 text-center shadow-sm">
      <MiotsuIcon className="mb-4 size-8 text-muted-foreground/60" />
      <p className="text-base font-medium text-foreground">{title}</p>
      <p className="mt-2 max-w-md text-sm text-muted-foreground">
        {error?.message ||
          t(
            'taskPage.miotsu.unavailableBody',
            'Verify the connection, or manage the integration token in Miotsu, before browsing its issues.'
          )}
      </p>
      {actionError ? <p className="mt-2 text-xs text-destructive">{actionError}</p> : null}
      <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
        {tokenState !== 'missing' && (tokenState !== null || error !== null) ? (
          <Button variant="outline" onClick={onRefresh}>
            <RefreshCw className="size-4" />
            {t('taskPage.miotsu.retry', 'Retry')}
          </Button>
        ) : null}
        {canVerify ? (
          <Button variant="outline" onClick={onVerify}>
            {t('taskPage.miotsu.verify', 'Verify connection')}
          </Button>
        ) : null}
        {canManageTokens ? (
          <Button variant="outline" onClick={onManageTokens}>
            <ExternalLink className="size-4" />
            {t('taskPage.miotsu.manageTokens', 'Manage tokens in Miotsu')}
          </Button>
        ) : null}
        <Button onClick={onOpenSettings}>
          <AlertCircle className="size-4" />
          {t('taskPage.miotsu.openSettings', 'Open Miotsu settings')}
        </Button>
      </div>
    </div>
  )
}
