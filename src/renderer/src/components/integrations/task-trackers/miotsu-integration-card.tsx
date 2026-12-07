import { useEffect, useState } from 'react'
import { AlertCircle } from 'lucide-react'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  MiotsuConnectionStatus,
  MiotsuCredentialError
} from '../../../../../shared/miotsu/miotsu-credential-types'
import { MiotsuIcon } from '@/components/icons/MiotsuIcon'
import { Button } from '@/components/ui/button'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useMiotsuPushStatus } from '@/hooks/use-miotsu-push-status'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { miotsuTargetKey } from '@/runtime/miotsu/runtime-miotsu-client'
import {
  IntegrationCardDetails,
  IntegrationCardShell
} from '../presentation/integration-card-shell'
import { MiotsuConnectDialog } from './miotsu-connect-dialog'
import { MiotsuConnectionRow, type MiotsuVerifyEntry } from './miotsu-connection-row'
import { MiotsuPushHealthLine } from './miotsu-push-health'
import { MiotsuBuildSettings } from './miotsu-build-settings'
import { resolveMiotsuCardState } from './miotsu-card-state'
import { MiotsuRevokeDialog } from './miotsu-revoke-dialog'
import { MIOTSU_INTEGRATION_SECTION_ID } from './task-provider-integration-section-ids'

export function MiotsuIntegrationCard({
  hostTarget
}: {
  /** The settings page's host: the keychain and RPC target the card reads and acts on. */
  hostTarget: RuntimeClientTarget
}): React.JSX.Element {
  const t = useTranslate()
  const connections = useAppStore((state) => state.miotsuConnections)
  const protection = useAppStore((state) => state.miotsuCredentialProtection)
  const statusError = useAppStore((state) => state.miotsuStatusError)
  const statusChecked = useAppStore((state) => state.miotsuStatusChecked)
  const statusContextKey = useAppStore((state) => state.miotsuStatusContextKey)
  const checkMiotsuConnection = useAppStore((state) => state.checkMiotsuConnection)
  const verifyMiotsuConnection = useAppStore((state) => state.verifyMiotsuConnection)
  const revokeMiotsuConnection = useAppStore((state) => state.revokeMiotsuConnection)
  const mountedRef = useMountedRef()
  const contextKey = miotsuTargetKey(hostTarget)
  const checking = !statusChecked || statusContextKey !== contextKey
  const card = resolveMiotsuCardState({ checking, connections, protection, statusError })
  const pushStatus = useMiotsuPushStatus(hostTarget, !checking)
  const [connectOpen, setConnectOpen] = useState(false)
  const [verifyByConnection, setVerifyByConnection] = useState<Record<string, MiotsuVerifyEntry>>(
    {}
  )
  const [revokeTarget, setRevokeTarget] = useState<MiotsuConnectionStatus | null>(null)
  const [revokeBusy, setRevokeBusy] = useState(false)
  const [revokeError, setRevokeError] = useState<MiotsuCredentialError | null>(null)
  const connectedCount =
    card.kind === 'connected' || card.kind === 'keychain-unavailable' ? card.connections.length : 0

  useEffect(() => {
    if (checking) {
      void checkMiotsuConnection(hostTarget)
    }
  }, [checkMiotsuConnection, checking, hostTarget])

  // A CLI disconnect or connect changes push health in main; re-read the connection rows then.
  useEffect(() => {
    if (!checking) {
      void checkMiotsuConnection(hostTarget, true)
    }
  }, [
    checkMiotsuConnection,
    checking,
    hostTarget,
    pushStatus?.connection?.account,
    pushStatus?.state
  ])

  const verify = async (connection: MiotsuConnectionStatus): Promise<void> => {
    const key = connectionKey(connection)
    setVerifyByConnection((current) => ({ ...current, [key]: { state: 'verifying' } }))
    const result = await verifyMiotsuConnection(hostTarget, selectionOf(connection))
    if (!mountedRef.current) {
      return
    }
    setVerifyByConnection((current) => ({
      ...current,
      [key]: result.ok
        ? { state: 'ok', verification: result.verification }
        : { state: 'error', error: result.error }
    }))
  }

  const revoke = async (): Promise<void> => {
    if (revokeTarget === null) {
      return
    }
    setRevokeBusy(true)
    setRevokeError(null)
    const result = await revokeMiotsuConnection(hostTarget, selectionOf(revokeTarget))
    if (!mountedRef.current) {
      return
    }
    setRevokeBusy(false)
    setRevokeTarget(null)
    if (!result.ok) {
      setRevokeError(result.error)
    }
  }

  return (
    <IntegrationCardShell
      settingsSectionId={MIOTSU_INTEGRATION_SECTION_ID}
      icon={<MiotsuIcon className="size-5" />}
      name="Miotsu"
      description={
        connectedCount > 0
          ? t('settings.integrations.miotsu.connected', 'Miotsu instances connected')
          : checking
            ? t(
                'settings.integrations.miotsu.checking',
                'Checking Miotsu access before showing setup actions.'
              )
            : t(
                'settings.integrations.miotsu.description',
                'Connect a Miotsu instance with a scoped integration token.'
              )
      }
      checking={checking}
      statusTone={connectedCount > 0 ? 'connected' : 'attention'}
      statusLabel={
        connectedCount > 0
          ? t('settings.integrations.miotsu.statusConnected', 'Connected')
          : t('settings.integrations.miotsu.statusNotConnected', 'Not connected')
      }
      actions={
        !checking ? (
          <Button
            variant={connectedCount > 0 ? 'outline' : 'default'}
            size="sm"
            onClick={() => setConnectOpen(true)}
            disabled={card.kind === 'keychain-unavailable'}
          >
            {connectedCount > 0
              ? t('settings.integrations.miotsu.addConnection', 'Add connection')
              : t('settings.integrations.miotsu.connectAction', 'Connect Miotsu')}
          </Button>
        ) : null
      }
    >
      <IntegrationCardDetails>
        {card.kind === 'keychain-unavailable' ? (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-lg border border-status-warning-border bg-status-warning-background px-3 py-2 text-status-warning"
          >
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
            <p className="min-w-0 text-xs leading-snug">
              {t(
                'settings.integrations.miotsu.keychainUnavailable',
                'Kairo cannot save a Miotsu token: {{reason}} Install and unlock a system keychain, then try again.',
                { reason: card.reason }
              )}
            </p>
          </div>
        ) : null}

        {card.kind === 'failed' ? (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive"
          >
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
            <p className="min-w-0 flex-1 text-xs leading-snug">{card.error.message}</p>
            <Button
              variant="ghost-destructive"
              size="sm"
              onClick={() => void checkMiotsuConnection(hostTarget, true)}
            >
              {t('settings.integrations.miotsu.retry', 'Retry')}
            </Button>
          </div>
        ) : null}

        {statusError && card.kind !== 'failed' ? (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive"
          >
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
            <p className="min-w-0 text-xs leading-snug">{statusError.message}</p>
          </div>
        ) : null}

        {revokeError ? (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive"
          >
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
            <p className="min-w-0 text-xs leading-snug">{revokeError.message}</p>
          </div>
        ) : null}

        {card.kind === 'connected' || card.kind === 'keychain-unavailable' ? (
          <div className="space-y-2">
            {card.connections.map(({ connection, shortInstallationId, tokenLabel, canVerify }) => (
              <MiotsuConnectionRow
                key={connectionKey(connection)}
                connection={connection}
                shortInstallationId={shortInstallationId}
                tokenLabel={tokenLabel}
                canVerify={canVerify}
                verifyBlockedReason={
                  canVerify
                    ? null
                    : card.kind === 'keychain-unavailable'
                      ? t(
                          'settings.integrations.miotsu.verifyKeychainUnavailable',
                          'Kairo cannot read the token while the OS keychain is unavailable.'
                        )
                      : t(
                          'settings.integrations.miotsu.verifyTokenMissing',
                          'Kairo has no sealed token to verify. Reconnect or revoke this connection.'
                        )
                }
                verifyEntry={verifyByConnection[connectionKey(connection)]}
                onVerify={() => void verify(connection)}
                onRevoke={() => setRevokeTarget(connection)}
              />
            ))}
            <MiotsuPushHealthLine status={pushStatus} />
            <MiotsuBuildSettings />
          </div>
        ) : !checking && card.kind === 'disconnected' ? (
          <>
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.integrations.miotsu.emptyBody',
                'Add a scoped integration token from your Miotsu settings. Kairo stores it in the OS keychain, verifies it with a read-only request and never shows it again.'
              )}
            </p>
            <p className="text-[11px] text-muted-foreground/70">
              {t(
                'settings.integrations.miotsu.emptyHint',
                'Tokens are created and revoked in Miotsu’s web settings.'
              )}
            </p>
          </>
        ) : null}

        <p className="text-[11px] text-muted-foreground/70">
          {t('settings.integrations.miotsu.scopeNote', 'Connections are stored on {{host}}.', {
            host: hostTarget.kind === 'environment' ? 'the selected host' : 'this computer'
          })}
        </p>
      </IntegrationCardDetails>

      <MiotsuConnectDialog
        open={connectOpen}
        onOpenChange={setConnectOpen}
        hostTarget={hostTarget}
      />
      <MiotsuRevokeDialog
        target={revokeTarget}
        busy={revokeBusy}
        onCancel={() => {
          if (!revokeBusy) {
            setRevokeTarget(null)
          }
        }}
        onConfirm={() => void revoke()}
      />
    </IntegrationCardShell>
  )
}

function selectionOf(connection: MiotsuConnectionStatus): {
  installationId: string
  apiOrigin: string
  account: string
} {
  return {
    installationId: connection.installationId,
    apiOrigin: connection.apiOrigin,
    account: connection.account
  }
}

function connectionKey(connection: MiotsuConnectionStatus): string {
  return `${connection.installationId}\u0000${connection.apiOrigin}\u0000${connection.account}`
}
