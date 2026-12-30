import type { Config } from '../config.js'

export const AUTHORIZE_PATH = '/v1/desktop/auth/authorize'

const REDIRECT_URI = /^http:\/\/127\.0\.0\.1:(\d{1,5})\/auth\/callback$/
export const CONSOLE_CLIENT_ID = 'kairo-console'
const CONSOLE_CALLBACK_PATH = '/admin/callback'
const CODE_CHALLENGE = /^[A-Za-z0-9_-]{43,128}$/
const ALLOWED_SCOPES = new Set(['openid', 'profile', 'email', 'offline_access'])
// oxlint-disable-next-line no-control-regex -- control characters are exactly what this content check rejects.
const CONTROL = /[\u0000-\u001f\u007f]/

const scopeWords = (scope: string): string[] => scope.split(/\s+/).filter(Boolean)

export function isAllowedScope(scope: string): boolean {
  const words = scopeWords(scope)
  return words.includes('openid') && words.every((word) => ALLOWED_SCOPES.has(word))
}

export type AuthorizeRequest = Readonly<{
  clientId: string
  responseType: 'code'
  redirectUri: string
  scope: string
  nonce: string
  state: string
  codeChallenge: string
  codeChallengeMethod: 'S256'
  localProfileId: string
  machineLabel?: string
  machinePlatform?: string
  signInFrom?: string
}>

export type AuthorizeParseResult =
  | { ok: true; value: AuthorizeRequest }
  | { ok: false; message: string }

export const AUTHORIZE_PARAM_NAMES = [
  'client_id',
  'response_type',
  'redirect_uri',
  'scope',
  'nonce',
  'state',
  'code_challenge',
  'code_challenge_method',
  'local_profile_id',
  'machine_label',
  'machine_platform',
  'sign_in_from'
] as const

function readSingle(
  source: URLSearchParams | Record<string, unknown>,
  name: string
): string | undefined | null {
  if (source instanceof URLSearchParams) {
    const values = source.getAll(name)
    return values.length > 1 ? null : values[0]
  }
  const value = source[name]
  if (value === undefined) {
    return undefined
  }
  return typeof value === 'string' ? value : null
}

function invalid(message: string): AuthorizeParseResult {
  return { ok: false, message }
}

function text(
  value: string | undefined,
  field: string,
  max: number,
  required: boolean
): { ok: true; value: string | undefined } | { ok: false; message: string } {
  if (value === undefined || value === '') {
    return required
      ? { ok: false, message: `${field} is required.` }
      : { ok: true, value: undefined }
  }
  if (value.length > max || CONTROL.test(value)) {
    return { ok: false, message: `${field} is not valid.` }
  }
  return { ok: true, value }
}

export function parseAuthorizeRequest(
  source: URLSearchParams | Record<string, unknown>,
  config: Config
): AuthorizeParseResult {
  for (const name of AUTHORIZE_PARAM_NAMES) {
    if (readSingle(source, name) === null) {
      return invalid(`${name} must appear once.`)
    }
  }

  const clientId = readSingle(source, 'client_id')
  if (!clientId || !config.auth.allowedClientIds.includes(clientId)) {
    return invalid('The client is not allowed to sign in here.')
  }
  if (readSingle(source, 'response_type') !== 'code') {
    return invalid('Only the authorization-code flow is supported.')
  }
  if (readSingle(source, 'code_challenge_method') !== 'S256') {
    return invalid('PKCE method S256 is required.')
  }
  const codeChallenge = readSingle(source, 'code_challenge')
  if (!codeChallenge || !CODE_CHALLENGE.test(codeChallenge)) {
    return invalid('The PKCE challenge is malformed.')
  }

  const redirectUri = readSingle(source, 'redirect_uri')
  if (clientId === CONSOLE_CLIENT_ID) {
    // The console is a browser client: exactly one same-origin callback, never loopback.
    const expected = `${new URL(config.publicBaseUrl).origin}${CONSOLE_CALLBACK_PATH}`
    if (redirectUri !== expected) {
      return invalid('The redirect address is not the allowed console callback.')
    }
  } else {
    const match = redirectUri ? REDIRECT_URI.exec(redirectUri) : null
    const port = match?.[1] ? Number(match[1]) : 0
    if (!match || port < 1 || port > 65_535) {
      return invalid('The redirect address is not an allowed loopback callback.')
    }
  }

  const scope = readSingle(source, 'scope')
  const scopes = scopeWords(scope ?? '')
  if (!isAllowedScope(scope ?? '')) {
    return invalid('The requested scope is not supported.')
  }

  const nonce = text(readSingle(source, 'nonce') ?? undefined, 'nonce', 512, true)
  if (!nonce.ok) {
    return invalid(nonce.message)
  }
  const state = text(readSingle(source, 'state') ?? undefined, 'state', 512, true)
  if (!state.ok) {
    return invalid(state.message)
  }
  const localProfileId = text(
    readSingle(source, 'local_profile_id') ?? undefined,
    'local_profile_id',
    256,
    true
  )
  if (!localProfileId.ok) {
    return invalid(localProfileId.message)
  }
  const machineLabel = text(
    readSingle(source, 'machine_label') ?? undefined,
    'machine_label',
    128,
    false
  )
  if (!machineLabel.ok) {
    return invalid(machineLabel.message)
  }
  const machinePlatform = text(
    readSingle(source, 'machine_platform') ?? undefined,
    'machine_platform',
    128,
    false
  )
  if (!machinePlatform.ok) {
    return invalid(machinePlatform.message)
  }
  const signInFrom = text(
    readSingle(source, 'sign_in_from') ?? undefined,
    'sign_in_from',
    64,
    false
  )
  if (!signInFrom.ok) {
    return invalid(signInFrom.message)
  }

  return {
    ok: true,
    value: {
      clientId,
      responseType: 'code',
      redirectUri: redirectUri as string,
      scope: [...new Set(scopes)].join(' '),
      nonce: nonce.value as string,
      state: state.value as string,
      codeChallenge,
      codeChallengeMethod: 'S256',
      localProfileId: localProfileId.value as string,
      ...(machineLabel.value === undefined ? {} : { machineLabel: machineLabel.value }),
      ...(machinePlatform.value === undefined ? {} : { machinePlatform: machinePlatform.value }),
      ...(signInFrom.value === undefined ? {} : { signInFrom: signInFrom.value })
    }
  }
}

// Order-independent canonical form for the CSRF token; values are the validated ones only.
export function canonicalAuthorizeFields(request: AuthorizeRequest): string {
  return JSON.stringify([
    request.clientId,
    request.responseType,
    request.redirectUri,
    request.scope,
    request.nonce,
    request.state,
    request.codeChallenge,
    request.codeChallengeMethod,
    request.localProfileId,
    request.machineLabel ?? '',
    request.machinePlatform ?? '',
    request.signInFrom ?? ''
  ])
}
