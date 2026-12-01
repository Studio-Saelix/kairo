import { CheckCircle2, ExternalLink, LoaderCircle, Unlink } from 'lucide-react'
import type {
  MiotsuConnectionStatus,
  MiotsuCredentialError,
  MiotsuVerification
} from '../../../../../shared/miotsu/miotsu-credential-types'
import { buildMiotsuTokenSettingsUrl } from '../../../../../shared/miotsu/miotsu-browser-url'
import type { Translate } from '@/i18n/use-translate'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { useIntegrationSubordinateRowClass } from '../presentation/integration-card-presentation'
import { resolveMiotsuTokenState, type MiotsuTokenState } from './miotsu-card-state'

export type MiotsuVerifyEntry =
  | { state: 'verifying' }
  | { state: 'ok'; verification: MiotsuVerification }
  | { state: 'error'; error: MiotsuCredentialError }

export function MiotsuConnectionRow({
  connection,
  shortInstallationId,
  tokenLabel,
  canVerify,
  verifyBlockedReason,
  verifyEntry,
  onVerify,
  onRevoke
}: {
  connection: MiotsuConnectionStatus
  shortInstallationId: string
  tokenLabel: string
  canVerify: boolean
  verifyBlockedReason: string | null
  verifyEntry: MiotsuVerifyEntry | undefined
  onVerify: () => void
  onRevoke: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const rowClass = useIntegrationSubordinateRowClass('space-y-2')
  const state = resolveMiotsuTokenState(
    connection,
    verifyEntry?.state === 'error' ? verifyEntry.error : null,
    verifyEntry?.state === 'ok'
  )
  const tokensUrl = buildMiotsuTokenSettingsUrl({
    webBaseUrl: connection.webBaseUrl,
    webOrigin: connection.webOrigin
  })

  return (
    <div className={rowClass}>
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-foreground">{connection.account}</p>
          <p className="truncate text-xs text-muted-foreground">
            {connection.application.name}
            {connection.application.version ? ` ${connection.application.version}` : ''} ·{' '}
            {connection.apiOrigin}
          </p>
        </div>
        <TokenStateBadge state={state} />
        <Button
          variant="outline"
          size="sm"
          onClick={onVerify}
          disabled={!canVerify || verifyEntry?.state === 'verifying'}
          title={canVerify ? undefined : (verifyBlockedReason ?? undefined)}
        >
          {verifyEntry?.state === 'verifying' ? (
            <LoaderCircle className="size-3.5 animate-spin" />
          ) : null}
          {t('settings.integrations.miotsu.verify', 'Verify')}
        </Button>
        <Button variant="ghost-destructive" size="sm" onClick={onRevoke}>
          <Unlink className="size-3.5" />
          {t('settings.integrations.miotsu.revoke', 'Revoke this token')}
        </Button>
      </div>

      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs">
        <dt className="text-muted-foreground">
          {t('settings.integrations.miotsu.installation', 'Installation')}
        </dt>
        <dd className="truncate font-mono" title={connection.installationId}>
          {shortInstallationId}
        </dd>
        <dt className="text-muted-foreground">
          {t('settings.integrations.miotsu.apiOrigin', 'API origin')}
        </dt>
        <dd className="truncate">{connection.apiOrigin}</dd>
        <dt className="text-muted-foreground">
          {t('settings.integrations.miotsu.tokenPrefix', 'Token')}
        </dt>
        <dd className="truncate font-mono">{tokenLabel}</dd>
        <dt className="text-muted-foreground">
          {t('settings.integrations.miotsu.scopes', 'Proven scopes')}
        </dt>
        <dd className="truncate">
          {connection.scopes.length === 0
            ? t('settings.integrations.miotsu.none', 'None proven')
            : connection.scopes.join(', ')}
        </dd>
        <dt className="text-muted-foreground">
          {t('settings.integrations.miotsu.level', 'Effective level')}
        </dt>
        <dd>{connection.level}</dd>
        <dt className="text-muted-foreground">
          {t('settings.integrations.miotsu.expiry', 'Expiry')}
        </dt>
        <dd>
          {connection.expiresAt === null
            ? t('settings.integrations.miotsu.notRecorded', 'Not recorded')
            : formatTimestamp(connection.expiresAt, intlLocale)}
        </dd>
        <dt className="text-muted-foreground">
          {t('settings.integrations.miotsu.lastVerified', 'Last verified')}
        </dt>
        <dd>
          {connection.lastVerifiedAt === null
            ? t('settings.integrations.miotsu.never', 'Never')
            : formatTimestamp(connection.lastVerifiedAt, intlLocale)}
        </dd>
      </dl>

      {state === 'rejected' || state === 'expired' || state === 'missing' ? (
        <p role="alert" className="text-xs text-destructive">
          {tokenStateMessage(state, t)}
        </p>
      ) : null}

      {verifyEntry?.state === 'error' ? (
        <p role="alert" className="text-xs text-destructive">
          {verifyEntry.error.message}
        </p>
      ) : null}

      {verifyEntry?.state === 'ok' ? (
        <div className="rounded-md border border-border/60 bg-background/40 px-2.5 py-2 text-xs">
          <p className="flex items-center gap-1.5 text-status-success">
            <CheckCircle2 className="size-3.5" />
            {t(
              'settings.integrations.miotsu.verifiedIdentity',
              'Verified {{application}} installation {{installation}}',
              {
                application: verifyEntry.verification.identity.applicationName,
                installation: verifyEntry.verification.identity.installationId.slice(0, 8)
              }
            )}
          </p>
          <p className="mt-1 text-muted-foreground">
            {t('settings.integrations.miotsu.capabilities', 'Capabilities: {{capabilities}}', {
              capabilities:
                verifyEntry.verification.capabilities
                  .map((capability) => `${capability.name}@${capability.version}`)
                  .join(', ') || t('settings.integrations.miotsu.none', 'None proven')
            })}
          </p>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            if (tokensUrl !== null) {
              openAppHttpLink(tokensUrl, { destination: 'system' })
            }
          }}
          disabled={tokensUrl === null}
          title={
            tokensUrl === null
              ? t(
                  'settings.integrations.miotsu.manageTokensUnavailable',
                  'Miotsu did not advertise an HTTPS web origin Kairo can open.'
                )
              : tokensUrl
          }
        >
          <ExternalLink className="size-3.5" />
          {t('settings.integrations.miotsu.manageTokens', 'Manage tokens in Miotsu')}
        </Button>
        <span className="text-[11px] text-muted-foreground/70">
          {t(
            'settings.integrations.miotsu.createdInMiotsu',
            'Kairo never creates or lists tokens.'
          )}
        </span>
      </div>
    </div>
  )
}

function TokenStateBadge({ state }: { state: MiotsuTokenState }): React.JSX.Element {
  const t = useTranslate()
  const label =
    state === 'connected'
      ? t('settings.integrations.miotsu.stateConnected', 'Token active')
      : state === 'expired'
        ? t('settings.integrations.miotsu.stateExpired', 'Expired')
        : state === 'rejected'
          ? t('settings.integrations.miotsu.stateRejected', 'Rejected')
          : t('settings.integrations.miotsu.stateMissing', 'Token missing')
  const tone =
    state === 'connected'
      ? 'text-status-success'
      : state === 'missing'
        ? 'text-status-warning'
        : 'text-destructive'
  return <span className={`shrink-0 text-xs font-medium ${tone}`}>{label}</span>
}

function tokenStateMessage(state: MiotsuTokenState, t: Translate): string {
  if (state === 'expired') {
    return t(
      'settings.integrations.miotsu.expiredMessage',
      'This token expired. Create a new token in Miotsu, then connect again. Kairo kept the connection.'
    )
  }
  if (state === 'rejected') {
    return t(
      'settings.integrations.miotsu.rejectedMessage',
      'Miotsu rejected this token (revoked or expired). Create a new token in Miotsu, then connect again. Kairo kept the connection.'
    )
  }
  return t(
    'settings.integrations.miotsu.missingMessage',
    'Kairo has no sealed token for this connection. Connect again, or revoke the connection.'
  )
}

function formatTimestamp(value: string, intlLocale: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return value
  }
  return new Intl.DateTimeFormat(intlLocale, {
    dateStyle: 'medium',
    timeStyle: 'short'
  }).format(date)
}
