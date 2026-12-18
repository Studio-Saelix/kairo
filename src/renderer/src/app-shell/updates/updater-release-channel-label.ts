import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { isReleaseChannel, type ReleaseChannel } from '../../../../shared/updater/release-channel'

const CHANNEL_LABELS: Record<ReleaseChannel, (t: Translate) => string> = {
  stable: (t) => t('auto.components.settings.ReleaseChannelSection.stableLabel', 'Stable'),
  rc: (t) => t('auto.components.settings.ReleaseChannelSection.rcLabel', 'RC'),
  hourly: (t) => t('auto.components.settings.ReleaseChannelSection.hourlyLabel', 'Hourly'),
  adhoc: (t) => t('auto.components.settings.ReleaseChannelSection.adhocLabel', 'Ad hoc')
}

export function getReleaseChannelLabel(channel: string, t: Translate = translate): string {
  // Updater errors can carry an ID or its legacy English label.
  const id = channel.toLowerCase()
  return isReleaseChannel(id) ? CHANNEL_LABELS[id](t) : channel
}
