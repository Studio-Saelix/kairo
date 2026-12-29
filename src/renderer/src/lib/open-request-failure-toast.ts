import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

/** A link or bot open this window accepted, whose handler could not load. */
export function showOpenRequestFailedToast(): void {
  toast.error(translate('links.openRequestFailed', "Kairo couldn't open that. Try again."), {
    id: 'open-request-failed'
  })
}
