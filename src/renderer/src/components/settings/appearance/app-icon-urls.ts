import classicIconUrl from '../../../../../../resources/icon.png?url'
import {
  normalizeAppIconId,
  type AppIconId,
  type BuiltInAppIconId
} from '../../../../../shared/app-lifecycle/identity/app-icon'

// Kairo ships one built-in icon; a custom icon is previewed from userData elsewhere.
const BUILT_IN_APP_ICON_URLS = {
  classic: classicIconUrl
} satisfies Record<BuiltInAppIconId, string>

/** URL for an app icon id; an unknown or custom id falls back to the classic icon. */
export function getBuiltInAppIconUrl(value: AppIconId | string | undefined): string {
  const id = normalizeAppIconId(value)
  return id === 'custom' ? classicIconUrl : BUILT_IN_APP_ICON_URLS[id]
}
