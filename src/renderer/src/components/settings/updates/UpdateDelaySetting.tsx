import type React from 'react'
import { useId } from 'react'
import { useAppStore } from '../../../store/index'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { uiNumberFormat } from '@/i18n/ui-intl-formatters'
import type { UpdateStatus } from '../../../../../shared/updater/update-status-types'
import { getOrcaCloudTeamCapabilities } from '../../../../../shared/orca-profiles/orca-cloud-team-policy'
import {
  normalizeUpdateDelayDays,
  UPDATE_DELAY_DAY_OPTIONS
} from '../../../../../shared/updater/update-delay'
import { getUpdateDelayDescription, getUpdateDelayTitle } from './update-delay-copy'

// Intl formatter caches key on option identity, so this must be a module constant.
const DAY_UNIT_FORMAT: Intl.NumberFormatOptions = {
  style: 'unit',
  unit: 'day',
  unitDisplay: 'long'
}

function formatDelayDays(days: number, t: Translate = translate, intlLocale?: string): string {
  if (days === 0) {
    return t('settings.updateDelay.none', 'No delay')
  }
  // Intl pluralizes and localizes "1 day" / "7 days" without per-locale catalog entries.
  return uiNumberFormat(DAY_UNIT_FORMAT, intlLocale).format(days)
}

// Re-check so the status row reflects the new delay without waiting a day.
function canRecheckAfterDelayChange(status: UpdateStatus): boolean {
  return (
    status.state === 'idle' ||
    status.state === 'checking' ||
    status.state === 'not-available' ||
    status.state === 'available' ||
    status.state === 'error'
  )
}

export function UpdateDelaySetting(): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const delayDays = useAppStore((s) => normalizeUpdateDelayDays(s.settings?.updateDelayDays))
  const teamDelayDays = useAppStore(
    (s) => getOrcaCloudTeamCapabilities(s.orcaProfileAuthStatus)?.teamPolicy?.updateDelayDays
  )
  const updateSettings = useAppStore((s) => s.updateSettings)
  const updateStatus = useAppStore((s) => s.updateStatus)
  const labelId = useId()
  const descriptionId = useId()
  const title = getUpdateDelayTitle(t)
  const description = getUpdateDelayDescription(t)
  const options = UPDATE_DELAY_DAY_OPTIONS.includes(delayDays)
    ? UPDATE_DELAY_DAY_OPTIONS
    : [...UPDATE_DELAY_DAY_OPTIONS, delayDays].sort((a, b) => a - b)

  const setDelayDays = (next: number): void => {
    if (next === delayDays) {
      return
    }
    const shouldRecheck = canRecheckAfterDelayChange(updateStatus)
    void updateSettings({ updateDelayDays: next }).then(() => {
      if (shouldRecheck) {
        void window.api.updater.check({ ignoreUpdateDelay: false })
      }
    })
  }

  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={[
        'update',
        'delay',
        'cooldown',
        'defer',
        'wait',
        'stable',
        'security',
        'supply chain'
      ]}
    >
      <SettingsRow
        label={title}
        labelId={labelId}
        className={teamDelayDays === undefined ? 'flex-nowrap' : undefined}
        control={
          teamDelayDays === undefined ? (
            <Select
              value={String(delayDays)}
              onValueChange={(value) => setDelayDays(Number(value))}
            >
              <SelectTrigger size="sm" aria-labelledby={labelId} aria-describedby={descriptionId}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {options.map((days) => (
                  <SelectItem key={days} value={String(days)}>
                    {formatDelayDays(days, t, intlLocale)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <span className="text-sm text-muted-foreground">
              {t('settings.updateDelay.teamManaged', 'Set by your team')}
              {' · '}
              {formatDelayDays(teamDelayDays, t, intlLocale)}
            </span>
          )
        }
      />
      <span id={descriptionId} className="sr-only">
        {description}
      </span>
    </SearchableSetting>
  )
}

type DelayedUpdatePanelProps = {
  delayedUpdate: DelayedUpdate
  now: number
  checking: boolean
  onSkipDelayOnce?: () => void
}

export function DelayedUpdatePanel({
  delayedUpdate,
  now,
  checking,
  onSkipDelayOnce
}: DelayedUpdatePanelProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const releasedAt = Date.parse(delayedUpdate.releasedAt)
  const availableAt = Date.parse(delayedUpdate.availableAt)
  const total = Math.max(availableAt - releasedAt, 1)
  const percent = Math.min(100, Math.max(0, ((now - releasedAt) / total) * 100))
  const cleared = !isDelayedUpdatePending(delayedUpdate, now)
  // Absolute release dates avoid rounding clashes like "3 days ago" against a 3-day delay.
  const released = formatUpdateDelayDate(releasedAt, intlLocale)
  const relative = formatUiRelativeTime(availableAt - now, intlLocale)
  const availableLabel =
    availableAt - now < DAY_MS
      ? t('settings.updateDelay.availableSoon', 'Available to you {{relative}}', {
          relative
        })
      : t('settings.updateDelay.availableOn', 'Available to you {{date}} ({{relative}})', {
          date: formatUpdateDelayDate(availableAt, intlLocale),
          relative
        })
  const Icon = cleared ? CircleCheck : Clock
  return (
    <div className="flex max-w-md gap-3 rounded-md border border-border bg-muted/30 p-3">
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1 space-y-2">
        <div className="space-y-0.5">
          <p className="text-xs font-medium text-foreground">
            {cleared
              ? t('settings.updateDelay.clearedTitle', 'Kairo {{version}} is ready', {
                  version: delayedUpdate.version
                })
              : t('settings.updateDelay.heldTitle', 'Kairo {{version}} is on hold', {
                  version: delayedUpdate.version
                })}
          </p>
          <p className="text-pretty text-xs text-muted-foreground">
            {t('settings.updateDelay.released', 'Released {{released}}', { released })}
            {cleared ? null : ` · ${availableLabel}`}
          </p>
        </div>
        {cleared ? null : (
          <Progress
            value={percent}
            getValueLabel={() => availableLabel}
            className="h-1"
            aria-label={t(
              'settings.updateDelay.progress',
              'Time until Kairo {{version}} is available',
              { version: delayedUpdate.version }
            )}
          />
        )}
        <div className="flex items-center gap-3">
          {!cleared && onSkipDelayOnce ? (
            <Button
              variant="outline"
              size="xs"
              onClick={onSkipDelayOnce}
              disabled={checking}
              title={t(
                'settings.updateDelay.skipDelayOnceHint',
                'Check for this release now. Your delay setting stays the same.'
              )}
            >
              {checking ? <Loader2 className="animate-spin" /> : null}
              {t('settings.updateDelay.ee1d96f74a', 'Skip delay once')}
            </Button>
          ) : null}
          <a
            href={getReleaseNotesUrlForVersion(delayedUpdate.version)}
            target="_blank"
            onClick={openAppHttpLinkFromAnchor}
            rel="noopener noreferrer"
            className="text-xs text-muted-foreground underline hover:text-foreground"
          >
            {t('auto.components.settings.GeneralUpdateSettingsSection.8a52ca1d02', 'Release notes')}
          </a>
        </div>
      </div>
    </div>
  )
}
