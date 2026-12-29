import { useCallback, useRef } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { persistConfirmationSkipPreference } from '@/lib/confirmation/confirmation-skip-preference'
import type { PairedMobileDevice } from './paired-mobile-devices'

/** Asks before a phone is removed. One signed in to Kairo is signed out everywhere, so it always asks. */
export function useConfirmPhoneRemoval(): (
  devices: readonly PairedMobileDevice[],
  deviceId: string
) => Promise<boolean> {
  const confirm = useConfirmationDialog()
  // A second click while the question is still opening asks nothing more.
  const asking = useRef(false)
  return useCallback(
    async (devices, deviceId) => {
      const phone = devices.find((device) => device.deviceId === deviceId)
      if (!phone || asking.current) {
        return !phone
      }
      if (!phone.signedIn && useAppStore.getState().settings?.skipRemovePhoneConfirm) {
        return true
      }
      asking.current = true
      return await confirm({
        title: translate('auto.components.mobile.phoneRemoval.title', 'Remove {{deviceName}}?', {
          deviceName: phone.name
        }),
        description: phone.signedIn
          ? translate(
              'auto.components.mobile.phoneRemoval.description',
              'It will be signed out of Kairo and can’t open your computers anymore.'
            )
          : translate(
              'auto.components.mobile.phoneRemoval.pairedDescription',
              'It can’t connect until you pair it again.'
            ),
        confirmLabel: translate('auto.components.mobile.phoneRemoval.remove', 'Remove'),
        confirmVariant: 'destructive',
        dontAskAgain: phone.signedIn
          ? undefined
          : {
              onConfirmed: () => persistConfirmationSkipPreference('skipRemovePhoneConfirm')
            }
      }).finally(() => {
        asking.current = false
      })
    },
    [confirm]
  )
}

/** `stillSignedIn`: this computer cut it off, but Kairo has yet to sign it out for the others.
 *  `signOutUnsaved`: that is forgotten once Kairo quits. */
export function toastPhoneRemoved({
  stillSignedIn,
  signOutUnsaved
}: { stillSignedIn?: true; signOutUnsaved?: true } = {}): void {
  if (!stillSignedIn) {
    toast.success(translate('auto.components.mobile.phoneRemoval.removed', 'Phone removed'))
    return
  }
  toast.success(
    translate('auto.components.mobile.phoneRemoval.removedHere', 'Removed from this computer'),
    {
      description: signOutUnsaved
        ? translate(
            'auto.components.mobile.phoneRemoval.signOutUnsaved',
            'Kairo couldn’t sign the phone out yet, so it can still open your other computers. Kairo will keep trying, but only until you quit it.'
          )
        : translate(
            'auto.components.mobile.phoneRemoval.stillSignedIn',
            'Kairo couldn’t sign the phone out yet, so it can still open your other computers. Kairo will keep trying.'
          )
    }
  )
}

export function toastPhoneNotRemoved(): void {
  toast.error(
    translate('auto.components.mobile.phoneRemoval.notRemoved', 'Couldn’t remove the phone')
  )
}
