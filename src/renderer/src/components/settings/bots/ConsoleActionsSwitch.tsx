import { useBotHostOrcaAccount } from '@/lib/bot-host-orca-account'
import { botHostTarget } from '@/lib/bot-hosts'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting
} from '../host-scope/use-host-setting'
import type { BotSettingsComputer } from './bot-settings-computers'

/** Whether the computer's owner may act on its bots and automations from Kairo Cloud in a browser. */
export function ConsoleActionsSwitch({
  computer
}: {
  computer: BotSettingsComputer
}): React.JSX.Element | null {
  const t = useTranslate()
  const account = useBotHostOrcaAccount(computer.hostId)
  const settings = useAppStoreKey('settings')
  const { setting, readOnly, update } = useHostSetting({
    owner: botHostTarget(computer.hostId),
    settingKey: 'consoleBotActionsEnabled',
    localSettings: settings ?? {},
    updateLocalSettings: appStoreActions.updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(computer.name, t)
  })
  // A build with no Kairo Cloud behind it has nothing to allow.
  if (account?.state === 'unconfigured') {
    return null
  }
  const tooOld = setting.state === 'unsupported' || readOnly
  return (
    <SettingsSwitchRow
      label={t('settings.bots.consoleActions', 'Allow changes from Kairo Cloud')}
      description={
        tooOld
          ? getHostSettingUnsupportedNote(computer.name, t)
          : setting.state === 'error'
            ? t(
                'components.settings.hostScope.loadFailed',
                'Could not load settings for this host.'
              )
            : t(
                'settings.bots.consoleActionsDescription',
                'When you sign in to Kairo Cloud in a browser, you can read and answer the bots on {{host}}, stop them or go back in their chats, and change them and its automations. Kairo Cloud can’t turn this on.',
                { host: computer.name }
              )
      }
      checked={setting.state === 'ready' && setting.value}
      disabled={setting.state !== 'ready' || tooOld}
      onChange={() => {
        if (setting.state === 'ready') {
          void update(!setting.value)
        }
      }}
    />
  )
}
