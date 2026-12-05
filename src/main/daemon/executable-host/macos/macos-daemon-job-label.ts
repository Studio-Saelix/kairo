import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { DAEMON_JOB_LABEL_PREFIX } from '../../../../shared/app-lifecycle/identity/product-identity'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'

/** Keep labels stable across upgrades, isolated by profile, protocol, and optional role suffix. */
export function macDaemonJobLabel(
  userDataPath: string,
  protocolVersion = PROTOCOL_VERSION,
  labelSuffix?: string
): string {
  const profileKey = createHash('sha256').update(resolve(userDataPath)).digest('hex').slice(0, 16)
  const suffix = labelSuffix ? `.${labelSuffix}` : ''
  return `${DAEMON_JOB_LABEL_PREFIX}.${profileKey}.v${protocolVersion}${suffix}`
}
