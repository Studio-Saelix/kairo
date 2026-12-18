import { useEffect, useRef } from 'react'
import type { MiotsuPushStatus } from '../../../shared/miotsu/miotsu-push-types'
import type { RuntimeClientTarget } from '../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { miotsuTargetKey } from '@/runtime/miotsu/runtime-miotsu-client'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'

/**
 * Keeps the renderer's push health current and follows main's status pushes. Every mount reads
 * fresh build state, so a task page opened after a build changed never shows a stale row.
 */
export function useMiotsuPushStatus(
  target: RuntimeClientTarget,
  enabled = true
): MiotsuPushStatus | null {
  const status = useAppStoreKey('miotsuPushStatus')
  const check = appStoreActions.checkMiotsuPushStatus
  const setStatus = appStoreActions.setMiotsuPushStatus
  const targetRef = useRef(target)
  const targetKey = miotsuTargetKey(target)

  useEffect(() => {
    targetRef.current = target
  }, [target])

  useEffect(() => {
    if (enabled) {
      void check(targetRef.current, true)
    }
  }, [check, enabled, targetKey])

  useEffect(() => {
    const subscribe = window.api?.miotsu?.onPushStatus
    if (typeof subscribe !== 'function') {
      return
    }
    return subscribe(setStatus)
  }, [setStatus])

  return status
}
