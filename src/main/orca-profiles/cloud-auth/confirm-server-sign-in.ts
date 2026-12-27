import {
  isOrcaCloudSignInPage,
  type ServerSignInConfirmation
} from '../../../shared/orca-account-server-sign-in'
import { mainSessionFetch } from '../../network/main-session-fetch'
import { cancelUnreadResponseBody } from '../../lib/unread-response-body'
import { runWithFreshOrcaCloudSession } from '../cloud-session/profile-cloud-session-refresh'
import { ensureActiveOrcaProfile } from '../profile-index-store'
import { getOrcaCloudAuthConfig } from './profile-cloud-auth-config'
import { OrcaCloudRequestError } from './profile-cloud-request-error'

// The approval page waits on this, so a slow cloud only costs the person a typed code.
const CONFIRM_TIMEOUT_MS = 5_000

/**
 * Tells Kairo Cloud that this signed-in computer started the server's sign-in, so its page doesn't
 * ask for the code. Best effort: an older cloud has no such route, and the page then asks.
 */
export async function confirmServerSignIn(
  userDataPath: string,
  { verificationUrl, userCode }: ServerSignInConfirmation
): Promise<void> {
  const state = getOrcaCloudAuthConfig()
  if (!state.configured || !isOrcaCloudSignInPage(verificationUrl, state.config.apiBaseUrl)) {
    return
  }
  const requestId = new URL(verificationUrl).pathname.split('/').pop()
  if (!requestId) {
    return
  }
  const confirmed = runWithFreshOrcaCloudSession(
    state.config,
    ensureActiveOrcaProfile(userDataPath),
    userDataPath,
    async (session) => {
      const response = await mainSessionFetch(
        new URL('/v1/server-sign-in/requests/confirm', `${state.config.apiBaseUrl}/`),
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${session.accessToken}`
          },
          body: JSON.stringify({ requestId, userCode }),
          redirect: 'error',
          signal: AbortSignal.timeout(CONFIRM_TIMEOUT_MS)
        }
      )
      await cancelUnreadResponseBody(response)
      if (response.status === 401) {
        throw new OrcaCloudRequestError(401)
      }
    }
  )
  await Promise.race([
    confirmed.catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, CONFIRM_TIMEOUT_MS))
  ])
}
