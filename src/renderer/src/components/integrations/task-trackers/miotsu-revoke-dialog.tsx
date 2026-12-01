import { LoaderCircle } from 'lucide-react'
import type { MiotsuConnectionStatus } from '../../../../../shared/miotsu/miotsu-credential-types'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'

export function MiotsuRevokeDialog({
  target,
  busy,
  onCancel,
  onConfirm
}: {
  target: MiotsuConnectionStatus | null
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) {
          onCancel()
        }
      }}
    >
      <DialogContent className="sm:max-w-md" overlayClassName="z-[110]" initialFocus="cancel">
        <DialogHeader>
          <DialogTitle>
            {t('settings.integrations.miotsu.revokeTitle', 'Revoke this token?')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'settings.integrations.miotsu.revokeDescription',
              'Kairo calls DELETE /tokens/current on {{origin}}, then deletes the sealed local copy. The token stops working; the connection record stays if revocation fails.',
              { origin: target?.apiOrigin ?? '' }
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={onCancel} disabled={busy}>
            {t('settings.integrations.miotsu.cancel', 'Cancel')}
          </Button>
          <Button variant="destructive" size="sm" onClick={onConfirm} disabled={busy}>
            {busy ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
            {t('settings.integrations.miotsu.revokeConfirm', 'Revoke token')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
