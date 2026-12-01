import { applicationHomePath } from '../../../shared/app-lifecycle/identity/application-home'
import { MiotsuCredentialStore } from './miotsu-credential-store'
import { MiotsuConnectionService } from './miotsu-connection-service'

let service: MiotsuConnectionService | null = null
let store: MiotsuCredentialStore | null = null

/** One store per process, shared by the credential and issue services. */
export function getMiotsuCredentialStore(): MiotsuCredentialStore {
  store ??= new MiotsuCredentialStore({ baseDirectory: applicationHomePath() })
  return store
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
