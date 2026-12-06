import type React from 'react'
import { AlertCircle } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'

export type AccountDeletionPreviewErrorReason = 'rate-limited' | 'reconnect-required' | 'failed'
export type AccountDeletionSubmitFailure =
  | 'rate-limited'
  | 'already-frozen'
  | 'before-freeze'
  | 'after-freeze'
  | 'unknown-outcome'

export function AccountDeletionErrorNotice({
  title,
  detail
}: {
  title: string
  detail: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      role="alert"
      className="flex items-start gap-3 rounded-lg border border-border bg-muted/20 px-3.5 py-3"
    >
      <AlertCircle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive" />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium leading-5">{title}</p>
        <p className="mt-0.5 text-xs leading-[18px] text-muted-foreground">{detail}</p>
      </div>
    </div>
  )
}

export function AccountDeletionPreviewErrorNotice({
  reason
}: {
  reason: AccountDeletionPreviewErrorReason
}): React.JSX.Element {
  const t = useTranslate()
  const title =
    reason === 'rate-limited'
      ? t('settings.deleteAccount.error.rateLimitedTitle', 'Too many requests')
      : reason === 'reconnect-required'
        ? t('settings.deleteAccount.error.expiredTitle', 'Session expired')
        : t('settings.deleteAccount.error.previewTitle', 'Couldn’t check your account')
  const detail =
    reason === 'rate-limited'
      ? t('settings.deleteAccount.error.rateLimitedDetail', 'Wait a minute and try again.')
      : reason === 'reconnect-required'
        ? t('settings.deleteAccount.error.expiredDetail', 'Sign in again to check your account.')
        : t('settings.deleteAccount.error.previewDetail', 'Try again.')
  return <AccountDeletionErrorNotice title={title} detail={detail} />
}

export function AccountDeletionSubmitFailureNotice({
  failure
}: {
  failure: AccountDeletionSubmitFailure
}): React.JSX.Element {
  const t = useTranslate()
  if (failure === 'rate-limited') {
    return (
      <AccountDeletionErrorNotice
        title={t('settings.deleteAccount.error.rateLimitedTitle', 'Too many requests')}
        detail={t(
          'settings.deleteAccount.error.startRateLimitedDetail',
          'Nothing was changed. Wait a minute and try again.'
        )}
      />
    )
  }
  if (failure === 'already-frozen') {
    return (
      <AccountDeletionErrorNotice
        title={t('settings.deleteAccount.error.alreadyFrozenTitle', 'Account already locked')}
        detail={t(
          'settings.deleteAccount.error.alreadyFrozenDetail',
          'Contact your Kairo Cloud administrator for help.'
        )}
      />
    )
  }
  if (failure === 'after-freeze') {
    return (
      <AccountDeletionErrorNotice
        title={t(
          'settings.deleteAccount.error.afterFreezeTitle',
          'Deletion started, but hit a problem'
        )}
        detail={t(
          'settings.deleteAccount.error.afterFreezeDetail',
          'Deletion started. Contact your Kairo Cloud administrator if you need help.'
        )}
      />
    )
  }
  if (failure === 'unknown-outcome') {
    return (
      <AccountDeletionErrorNotice
        title={t('settings.deleteAccount.error.unknownOutcomeTitle', 'Couldn’t confirm deletion')}
        detail={t(
          'settings.deleteAccount.error.unknownOutcomeDetail',
          'Check again before retrying.'
        )}
      />
    )
  }
  return (
    <AccountDeletionErrorNotice
      title={t('settings.deleteAccount.error.startTitle', 'Couldn’t start deletion')}
      detail={t('settings.deleteAccount.error.startDetail', 'Nothing was changed. Try again.')}
    />
  )
}
