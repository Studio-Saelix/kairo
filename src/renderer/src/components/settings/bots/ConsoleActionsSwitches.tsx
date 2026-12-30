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

type ConsoleSetting = 'consoleBotActionsEnabled' | 'consolePullActionsEnabled'

function ConsoleSwitch({
  computer,
  settingKey,
  label,
  description
}: {
  computer: BotSettingsComputer
  settingKey: ConsoleSetting
  label: string
  description: string
}): React.JSX.Element {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const { setting, readOnly, update } = useHostSetting({
    owner: botHostTarget(computer.hostId),
    settingKey,
    localSettings: settings ?? {},
    updateLocalSettings: appStoreActions.updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(computer.name, t)
  })
  const tooOld = setting.state === 'unsupported' || readOnly
  return (
    <SettingsSwitchRow
      label={label}
      description={
        tooOld
          ? getHostSettingUnsupportedNote(computer.name, t)
          : setting.state === 'error'
            ? t(
                'components.settings.hostScope.loadFailed',
                'Could not load settings for this host.'
              )
            : description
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

/** What the computer's owner may do on it from Kairo Cloud in a browser, one group of actions at a time. */
export function ConsoleActionsSwitches({
  computer
}: {
  computer: BotSettingsComputer
}): React.JSX.Element | null {
  const t = useTranslate()
  const account = useBotHostOrcaAccount(computer.hostId)
  // A build with no Kairo Cloud behind it has nothing to allow.
  if (account?.state === 'unconfigured') {
    return null
  }
  return (
    <>
      <ConsoleSwitch
        computer={computer}
        settingKey="consoleBotActionsEnabled"
        label={t('settings.bots.consoleActions', 'Allow changes from Kairo Cloud')}
        description={t(
          'settings.bots.consoleActionsDescription',
          'When you sign in to Kairo Cloud in a browser, you can read and answer the bots on {{host}}, stop them or go back in their chats, and change them and its automations. Kairo Cloud can’t turn this on.',
          { host: computer.name }
        )}
      />
      <ConsoleSwitch
        computer={computer}
        settingKey="consolePullActionsEnabled"
        label={t(
          'settings.bots.consolePullActions',
          'Allow pull requests and issues from Kairo Cloud'
        )}
        description={t(
          'settings.bots.consolePullActionsDescription',
          'From Kairo Cloud in a browser, you can create, review and merge the pull requests of the work on {{host}}, and create, move and comment on issues in the project tools it is signed in to. A merge always asks for your authenticator code. Kairo Cloud can’t turn this on.',
          { host: computer.name }
        )}
      />
    </>
  )
}
