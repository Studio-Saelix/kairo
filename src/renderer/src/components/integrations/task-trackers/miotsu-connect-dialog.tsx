import { useId, useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { MiotsuCredentialError } from '../../../../../shared/miotsu/miotsu-credential-types'
import { isMiotsuLoopbackHttpUrl } from '../../../../../shared/miotsu/miotsu-connection-url'
import { useMountedRef } from '@/hooks/useMountedRef'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { useAppStore } from '@/store/index'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'

type ConnectState = 'idle' | 'connecting' | 'error' | 'confirm'

export function MiotsuConnectDialog({
  open,
  onOpenChange,
  onConnected,
  hostTarget
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onConnected?: () => void
  hostTarget: RuntimeClientTarget
}): React.JSX.Element {
  const t = useTranslate()
  const connectMiotsu = useAppStore((state) => state.connectMiotsu)
  const mountedRef = useMountedRef()
  const urlId = useId()
  const tokenId = useId()
  const accountId = useId()
  const [baseUrl, setBaseUrl] = useState('')
  const [token, setToken] = useState('')
  const [account, setAccount] = useState('')
  const [connectState, setConnectState] = useState<ConnectState>('idle')
  const [error, setError] = useState<MiotsuCredentialError | null>(null)

  const reset = (): void => {
    setBaseUrl('')
    setToken('')
    setAccount('')
    setConnectState('idle')
    setError(null)
  }

  const dirty = baseUrl !== '' || token !== '' || account !== ''
  const guardOutsideDismiss = preventOutsideDismissWhenDirty(() => dirty)
  const connecting = connectState === 'connecting'
  const canConfirm =
    connectState === 'confirm' &&
    (error?.confirmations?.some((confirmation) => confirmation.kind !== 'redirect_origin') ?? false)

  const connect = async (confirm: boolean): Promise<void> => {
    const url = baseUrl.trim()
    const secret = token.trim()
    if (url === '' || secret === '' || connecting) {
      return
    }
    setConnectState('connecting')
    setError(null)
    const result = await connectMiotsu(hostTarget, {
      baseUrl: url,
      token: secret,
      ...(account.trim() === '' ? {} : { account: account.trim() }),
      ...(isMiotsuLoopbackHttpUrl(url) ? { allowLoopbackHttp: true } : {}),
      ...(confirm ? { confirmApiOrigin: true, confirmAuthentication: true } : {})
    })
    if (!mountedRef.current) {
      return
    }
    if (result.ok) {
      reset()
      onOpenChange(false)
      onConnected?.()
      return
    }
    setError(result.error)
    const confirmable =
      result.error.confirmations?.some((confirmation) => confirmation.kind !== 'redirect_origin') ??
      false
    setConnectState(
      result.error.code === 'confirmation_required' && confirmable ? 'confirm' : 'error'
    )
  }

  const handleOpenChange = (nextOpen: boolean): void => {
    if (connecting) {
      return
    }
    if (!nextOpen) {
      reset()
    }
    onOpenChange(nextOpen)
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        onPointerDownOutside={guardOutsideDismiss}
        className="sm:max-w-md"
        overlayClassName="z-[110]"
      >
        <DialogHeader>
          <DialogTitle>
            {t('settings.integrations.miotsu.connectTitle', 'Connect Miotsu')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'settings.integrations.miotsu.connectDescription',
              'Paste an existing Miotsu integration token. Create and manage tokens in Miotsu; Kairo cannot create or list them. The token stays in the OS keychain and is never shown again.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor={urlId}>{t('settings.integrations.miotsu.url', 'Miotsu URL')}</Label>
            <Input
              id={urlId}
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              placeholder={t(
                'settings.integrations.miotsu.urlPlaceholder',
                'https://miotsu.example.com'
              )}
              autoComplete="off"
              spellCheck={false}
              disabled={connecting}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={tokenId}>
              {t('settings.integrations.miotsu.token', 'Integration token')}
            </Label>
            <Input
              id={tokenId}
              type="password"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              disabled={connecting}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={accountId}>
              {t('settings.integrations.miotsu.accountLabel', 'Account label (optional)')}
            </Label>
            <Input
              id={accountId}
              value={account}
              onChange={(event) => setAccount(event.target.value)}
              placeholder={t('settings.integrations.miotsu.accountPlaceholder', 'e.g. work')}
              autoComplete="off"
              spellCheck={false}
              disabled={connecting}
            />
          </div>
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error.message}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => handleOpenChange(false)}
            disabled={connecting}
          >
            {t('settings.integrations.miotsu.cancel', 'Cancel')}
          </Button>
          <Button
            size="sm"
            onClick={() => void connect(connectState === 'confirm')}
            disabled={connecting || baseUrl.trim() === '' || token.trim() === ''}
          >
            {connecting ? <LoaderCircle className="mr-1.5 size-3.5 animate-spin" /> : null}
            {canConfirm
              ? t('settings.integrations.miotsu.confirmConnect', 'Confirm and connect')
              : t('settings.integrations.miotsu.connect', 'Connect')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
