import type React from 'react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '../../../store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { GeneralRemoteServerUpdates } from './GeneralRemoteServerUpdates'
import { ReleaseChannelSection } from './ReleaseChannelSection'
import { UpdateDelaySetting } from './UpdateDelaySetting'
import { AutomaticUpdatesSetting } from './AutomaticUpdatesSetting'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { getBuiltInAppIconUrl } from '../appearance/app-icon-urls'
import { APPLICATION_UPDATES_CONFIGURED } from '../../../../../shared/updater/application-updates-capability'
import { useNow } from '@/lib/window-activity/use-now'
import {
  getOrcaCloudTeamCapabilities,
  teamDisablesUpdatesFor
} from '../../../../../shared/orca-profiles/orca-cloud-team-policy'
import { resolveAutomaticUpdateMode } from '../../../../../shared/updater/automatic-update-mode'
import { UpdateStatusRow, splitVersion } from './UpdateStatusRow'
import { getUpdateStatusRowModel } from './update-status-row-model'
import { matchesSettingsSearch } from '../search/settings-search'
import { getGeneralUpdatesTitleSearchEntries } from '../general/general-search'
import { manualUpdateCopy, type ManualUpdateCopy } from './manual-update-copy'
import type { LinuxPackageType } from '../../../../../shared/updater/update-status-types'

function ManualUpdateRow({
  appVersion,
  iconUrl,
  copy
}: {
  appVersion: string | null
  iconUrl: string
  copy: ManualUpdateCopy
}): React.JSX.Element {
  const t = useTranslate()
  const version = splitVersion(appVersion)
  return (
    <div className="@container/about-status">
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3">
        <img
          src={iconUrl}
          alt=""
          aria-hidden
          className="col-start-1 row-start-1 row-end-3 size-7 rounded-md"
        />
        <div
          title={version.suffix ? (appVersion ?? undefined) : undefined}
          className="col-start-2 row-start-1 flex min-w-0 text-sm font-medium"
        >
          <span className="shrink-0">
            {t('settings.general.about.version', 'Kairo {{version}}', { version: version.semver })}
          </span>
          {version.suffix ? <span className="min-w-0 truncate">{version.suffix}</span> : null}
        </div>
        <div className="col-start-2 row-start-2 min-w-0 self-start space-y-1">
          <p className="text-sm text-muted-foreground">{t(copy.titleKey, copy.titleFallback)}</p>
          <p className="text-settings-detail text-muted-foreground">
            {t(copy.statusKey, copy.statusFallback)}
          </p>
        </div>
      </div>
    </div>
  )
}
import { getCheckForUpdatesSearchEntry } from './updates-search'

export function GeneralUpdateSettingsSection({
  headerAction
}: { headerAction?: React.ReactNode } = {}): React.JSX.Element {
  const t = useTranslate()
  const updateStatus = useAppStoreKey('updateStatus')
  // Why: searching the card's name (or its old About name) means the whole card, not rows that also match.
  const searchQuery = useAppStoreKey('settingsSearchQuery')
  const showAllRows = matchesSettingsSearch(searchQuery, getGeneralUpdatesTitleSearchEntries())
  // Older hosts omit error versions; retain the target for accurate failure copy. Derived state,
  // not a ref, so the render stays pure.
  const [retainedVersion, setRetainedVersion] = useState<string | null>(null)
  const nextRetainedVersion =
    'version' in updateStatus && updateStatus.version
      ? updateStatus.version
      : updateStatus.state === 'checking' ||
          updateStatus.state === 'idle' ||
          updateStatus.state === 'not-available'
        ? // Clear old targets on clean/new cycles so later check failures cannot look like stale download failures.
          null
        : retainedVersion
  if (nextRetainedVersion !== retainedVersion) {
    setRetainedVersion(nextRetainedVersion)
  }

  const [appVersion, setAppVersion] = useState<string | null>(null)
  const [linuxPackageType, setLinuxPackageType] = useState<LinuxPackageType | null>(null)
  const installTarget = useAppStoreKey('retainedUpdateTarget')
  const appIcon = useAppStoreKey('settings', (settings) => settings?.appIcon)
  const automaticUpdateMode = useAppStoreKey('settings', (settings) =>
    resolveAutomaticUpdateMode(settings)
  )
  const teamPolicy = useAppStoreKey(
    'orcaProfileAuthStatus',
    (orcaProfileAuthStatus) => getOrcaCloudTeamCapabilities(orcaProfileAuthStatus)?.teamPolicy
  )
  const teamDelayDays = teamPolicy?.updateDelayDays
  const updatesDisabledByTeam = teamDisablesUpdatesFor(teamPolicy, appVersion)
  // The delay only matters when something will check: hidden when the team turns updates off, or
  // when the user turned checks off and the team neither sets a delay nor forces updates.
  const showUpdateDelay =
    !updatesDisabledByTeam &&
    (automaticUpdateMode !== 'off' ||
      teamDelayDays !== undefined ||
      teamPolicy?.forceUpdates === true)
  const [failedRestartTarget, setFailedRestartTarget] = useState<typeof installTarget>(null)
  const showManualRestart =
    updateStatus.installOnQuit === true &&
    (updateStatus.state === 'error' ||
      (updateStatus.state === 'downloaded' &&
        !updateStatus.installing &&
        installTarget !== null &&
        failedRestartTarget === installTarget))
  const now = useNow(
    60_000,
    updateStatus.state === 'not-available' && Boolean(updateStatus.delayedUpdate)
  )
  // Hide channel switching behind Option/Alt-click because it can downgrade to unvetted builds.
  const [channelSwitcherRevealed, setChannelSwitcherRevealed] = useState(false)

  useEffect(() => {
    let cancelled = false
    void window.api.updater.getVersion().then((version) => {
      if (!cancelled) {
        setAppVersion(version)
      }
    })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (APPLICATION_UPDATES_CONFIGURED) {
      return
    }
    const getLinuxPackageType = window.api.app.getLinuxPackageType
    if (!getLinuxPackageType) {
      return
    }
    let cancelled = false
    void getLinuxPackageType()
      .then((packageType) => {
        if (!cancelled) {
          setLinuxPackageType(packageType)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  const handleRestartToUpdate = (): void => {
    appStoreActions.setUpdateStartedInSettings(true)
    const unmark = (): void => appStoreActions.setUpdateStartedInSettings(false)
    void window.api.updater
      .quitAndInstall()
      // A refused or failed request emits no status, so its mark must not claim a later run.
      .then((admission) => !admission.accepted && unmark())
      .catch((error: unknown) => {
        unmark()
        setFailedRestartTarget(installTarget)
        // Read the status now, not when the click happened: macOS may have staged it meanwhile.
        if (!useAppStore.getState().updateStatus.installOnQuit) {
          toast.error(
            t(
              'auto.components.UpdateCard.restartToInstallFailed',
              'Could not restart to install the update.'
            ),
            { description: readIpcErrorDetail(error) }
          )
        }
      })
  }

  const handleDownload = (): void => {
    appStoreActions.setUpdateStartedInSettings(true)
    void window.api.updater.download().catch((error) => {
      appStoreActions.setUpdateStartedInSettings(false)
      toast.error(
        t(
          'auto.components.settings.GeneralUpdateSettingsSection.02dc082e70',
          'Could not start the update download.'
        ),
        { description: readIpcErrorDetail(error) }
      )
    })
  }

  const manualCopy = manualUpdateCopy(linuxPackageType)
  const model = getUpdateStatusRowModel(updateStatus, {
    showManualRestart,
    retainedVersion: nextRetainedVersion,
    canSkipDelay: teamDelayDays === undefined,
    updatesDisabledByTeam,
    now
  })

  return (
    <SettingsGroup
      key="updates"
      title={t('settings.general.about.title', 'Updates')}
      action={
        // The header sits 4px in; this lines a ghost action's text up with the rows' 20px right edge.
        headerAction ? <div className="pe-2">{headerAction}</div> : undefined
      }
      onHeaderClick={(event) => {
        // Only the title reveals channels; an Option-click on the header's Star must stay a star.
        const onAction = event.target instanceof Element && event.target.closest('button')
        if (event.altKey && !onAction) {
          setChannelSwitcherRevealed((revealed) => !revealed)
        }
      }}
    >
      <SearchableSetting
        title={t(
          'auto.components.settings.GeneralUpdateSettingsSection.6d27bd46e3',
          'Check for updates'
        )}
        description={
          APPLICATION_UPDATES_CONFIGURED
            ? t(
                'auto.components.settings.GeneralUpdateSettingsSection.ceb579abaf',
                'Check for app updates and install a newer Kairo version.'
              )
            : t(manualCopy.titleKey, manualCopy.titleFallback)
        }
        keywords={getCheckForUpdatesSearchEntry().keywords}
        forceVisible={showAllRows}
      >
        {APPLICATION_UPDATES_CONFIGURED ? (
          <UpdateStatusRow
            model={model}
            status={updateStatus}
            appVersion={appVersion}
            iconUrl={getBuiltInAppIconUrl(appIcon)}
            onDownload={handleDownload}
            onRestart={handleRestartToUpdate}
          />
        ) : (
          <ManualUpdateRow
            appVersion={appVersion}
            iconUrl={getBuiltInAppIconUrl(appIcon)}
            copy={manualCopy}
          />
        )}
      </SearchableSetting>
      {APPLICATION_UPDATES_CONFIGURED && !isWebClientLocation() ? (
        <AutomaticUpdatesSetting appVersion={appVersion} forceVisible={showAllRows} />
      ) : null}
      {APPLICATION_UPDATES_CONFIGURED && showUpdateDelay ? (
        <UpdateDelaySetting forceVisible={showAllRows} />
      ) : null}
      {channelSwitcherRevealed ? <ReleaseChannelSection /> : null}
      <GeneralRemoteServerUpdates forceVisible={showAllRows} />
    </SettingsGroup>
  )
}
