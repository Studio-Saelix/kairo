import type { Translate } from '@/i18n/use-translate'
import type { MiotsuActionBlockedReason } from '../../../../../shared/miotsu/miotsu-action-availability'

export function miotsuActionBlockedLabel(
  reason: MiotsuActionBlockedReason,
  capability: string,
  t: Translate
): string {
  switch (reason) {
    case 'credential-missing':
      return t(
        'taskPage.miotsu.blockedCredentialMissing',
        'Kairo has no saved token for this connection. Reconnect Miotsu in Settings.'
      )
    case 'not-verified':
      return t(
        'taskPage.miotsu.blockedNotVerified',
        'Verify this Miotsu connection before using its actions.'
      )
    case 'capability-deferred':
      return t(
        'taskPage.miotsu.blockedDeferred',
        'This Miotsu instance advertises {{capability}} only for a later token scope.',
        { capability }
      )
    case 'capability-not-advertised':
      return t(
        'taskPage.miotsu.blockedNotAdvertised',
        'This Miotsu instance does not advertise {{capability}}.',
        { capability }
      )
    case 'scope-not-granted':
      return t(
        'taskPage.miotsu.blockedScope',
        'This token does not carry the scope Miotsu needs for {{capability}}. Add it in Miotsu.',
        { capability }
      )
    default:
      return t('taskPage.miotsu.blocked', 'This Miotsu action is unavailable.')
  }
}
