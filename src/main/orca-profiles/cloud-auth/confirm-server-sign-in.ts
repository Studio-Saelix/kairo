import {
  isOrcaCloudSignInPage,
  type ServerSignInConfirmation
} from '../../../shared/orca-account-server-sign-in'
import type { BotInviteCloudCall } from '../../bots/team-share/bot-invite-email'
import { mainSessionFetch } from '../../network/main-session-fetch'
import { cancelUnreadResponseBody } from '../../lib/unread-response-body'
import { OrcaCloudRequestError } from './profile-cloud-request-error'

// The approval page waits on this, so a slow cloud only costs the person a typed code.
const CONFIRM_TIMEOUT_MS = 5_000

/**
 * Tells Kairo Cloud that this signed-in computer started the server's sign-in, so its page doesn't
 * ask for the code. Best effort: an older cloud has no such route, and the page then asks.
 */
export async function confirmServerSignIn(
  accountCloudCall: BotInviteCloudCall,
  { verificationUrl, userCode }: ServerSignInConfirmation
): Promise<void> {
  const confirmed = accountCloudCall(async (accessToken, apiBaseUrl) => {
    const requestId = isOrcaCloudSignInPage(verificationUrl, apiBaseUrl)
      ? new URL(verificationUrl).pathname.split('/').pop()
      : null
    if (!requestId) {
      return
    }
    const response = await mainSessionFetch(
      new URL('/v1/server-sign-in/requests/confirm', `${apiBaseUrl}/`),
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ requestId, userCode }),
        redirect: 'error',
        signal: AbortSignal.timeout(CONFIRM_TIMEOUT_MS)
      }
    )
    await cancelUnreadResponseBody(response)
    if (response.status === 401) {
      throw new OrcaCloudRequestError(401)
    }
  })
  await Promise.race([
    confirmed.catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, CONFIRM_TIMEOUT_MS))
  ])
}
