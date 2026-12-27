export type StepUpResult = { ok: true } | { ok: false; code: string; message: string }

const MESSAGES: Readonly<Record<string, string>> = {
  step_up_required: 'Enter your authenticator code to continue.',
  step_up_invalid: 'That authenticator code was not accepted. Wait for the next code and try again.',
  csrf: 'This page is out of date. Reload it and try again.',
  unauthorized: 'Your session ended. Sign in again.',
  machine_not_found: 'This machine is no longer available.',
  artifact_not_found: 'This artifact is no longer available.',
  payload_too_large: 'The request was too large. Reload the page and try again.',
  network: 'Could not reach Kairo Cloud. Check your connection and try again.'
}

export const stepUpMessage = (code: string): string =>
  MESSAGES[code] ?? `The action failed (${code}). Try again.`

function refused(code: string): StepUpResult {
  return { ok: false, code, message: stepUpMessage(code) }
}

export async function submitStepUpAction(
  options: { url: string; csrfToken: string; totp: string },
  fetchImpl: typeof fetch = fetch
): Promise<StepUpResult> {
  const totp = options.totp.trim()
  if (totp.length === 0) {
    return refused('step_up_required')
  }
  let response: Response
  try {
    response = await fetchImpl(options.url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'x-kairo-csrf': options.csrfToken
      },
      body: JSON.stringify({ totp })
    })
  } catch {
    return refused('network')
  }
  if (response.ok) {
    return { ok: true }
  }
  const body: unknown = await response.json().catch(() => null)
  const code =
    typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string'
      ? body.error
      : 'internal'
  return refused(code)
}
