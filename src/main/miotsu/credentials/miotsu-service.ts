import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { applicationHomePath } from '../../../shared/app-lifecycle/identity/application-home'
import { MiotsuCredentialStore } from './miotsu-credential-store'
import { MiotsuConnectionService } from './miotsu-connection-service'
import { resolveMiotsuE2ESecretStore } from './miotsu-e2e-memory-secret-store'

let service: MiotsuConnectionService | null = null
let store: MiotsuCredentialStore | null = null

/** One store per process, shared by the credential and issue services. */
export function getMiotsuCredentialStore(): MiotsuCredentialStore {
  store ??= createMiotsuCredentialStore()
  return store
}

function createMiotsuCredentialStore(): MiotsuCredentialStore {
  const e2eSecretStore = resolveMiotsuE2ESecretStore({
    env: process.env,
    isPackaged: isPackagedBuild()
  })
  return new MiotsuCredentialStore({
    baseDirectory: applicationHomePath(),
    ...(e2eSecretStore === null ? {} : { secretStore: () => e2eSecretStore })
  })
}

function isPackagedBuild(): boolean {
  try {
    return getAppEnvironment().isPackaged()
  } catch {
    // No installed host means production-like; refuse the E2E store rather than guess.
    return true
  }
}

/** The main-process service; it is the only owner of the Miotsu token. */
export function getMiotsuConnectionService(): MiotsuConnectionService {
  service ??= new MiotsuConnectionService({ store: getMiotsuCredentialStore() })
  return service
}

export function _resetMiotsuConnectionServiceForTests(): void {
  service = null
  store = null
}
