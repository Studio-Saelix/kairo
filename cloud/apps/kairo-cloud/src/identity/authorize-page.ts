import { CONSOLE_CLIENT_ID, type AuthorizeRequest } from './authorize-request.js'
import { KAIRO_MARK, KEY_ICON, orbit, signInStyle } from './auth-page-look.js'

// No inline script anywhere; styles are the only inline resource and form posts stay same-origin.
export const AUTH_PAGE_CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "font-src 'self'",
  "form-action 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'"
].join('; ')

export const AUTH_PAGE_HEADERS: Record<string, string> = {
  'Content-Security-Policy': AUTH_PAGE_CSP,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store'
}

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}

export function escapeHtml(value: string): string {
  return value.replaceAll(/[&<>"']/g, (character) => HTML_ESCAPES[character] ?? character)
}

// A short code the person can compare with the desktop's request; derived, never stored.
export function shortUserCode(seed: string): string {
  const groups: string[] = []
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let hash = 0
  for (const character of seed) {
    hash = (hash * 31 + character.charCodeAt(0)) >>> 0
  }
  for (let group = 0; group < 2; group += 1) {
    let value = hash
    let code = ''
    for (let index = 0; index < 4; index += 1) {
      code += alphabet[value % alphabet.length]
      value = Math.floor(value / alphabet.length) + 17
    }
    groups.push(code)
    hash = (hash * 1103515245 + 12345) >>> 0
  }
  return groups.join('-')
}

function hidden(name: string, value: string | undefined): string {
  return value === undefined
    ? ''
    : `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`
}

function requestFields(request: AuthorizeRequest): string {
  return [
    hidden('client_id', request.clientId),
    hidden('response_type', request.responseType),
    hidden('redirect_uri', request.redirectUri),
    hidden('scope', request.scope),
    hidden('nonce', request.nonce),
    hidden('state', request.state),
    hidden('code_challenge', request.codeChallenge),
    hidden('code_challenge_method', request.codeChallengeMethod),
    hidden('local_profile_id', request.localProfileId),
    hidden('machine_label', request.machineLabel),
    hidden('machine_platform', request.machinePlatform),
    hidden('sign_in_from', request.signInFrom)
  ].join('')
}

const PLATFORMS: Record<string, string> = {
  darwin: 'macOS',
  macos: 'macOS',
  linux: 'Linux',
  win32: 'Windows',
  windows: 'Windows'
}

export const platformLabel = (platform: string): string =>
  escapeHtml(PLATFORMS[platform] ?? platform)

export function codeBox(userCode: string): string {
  return `<p class="code">${userCode.split('-').map(escapeHtml).join('<i>-</i>')}</p>`
}

function descriptionRows(request: AuthorizeRequest): string {
  const rows: [string, string][] = []
  if (request.machineLabel) {
    rows.push(['Computer', escapeHtml(request.machineLabel)])
  }
  if (request.machinePlatform) {
    rows.push(['System', platformLabel(request.machinePlatform)])
  }
  if (request.signInFrom) {
    rows.push(['Asked from', escapeHtml(request.signInFrom)])
  }
  rows.push(['Profile', `Kairo desktop (${escapeHtml(request.localProfileId)})`])
  return rows.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')
}

export function renderHeader(title: string, lede?: string): string {
  return `<header><h1>${title}</h1>${lede === undefined ? '' : `<p>${lede}</p>`}</header>`
}

export function renderCredentialFields(email: string | undefined): string {
  return `<label class="field">Email
<input name="email" type="email" autocomplete="username" required maxlength="254" value="${escapeHtml(email ?? '')}"></label>
<label class="field">Password
<input name="password" type="password" autocomplete="current-password" required maxlength="1024"></label>
${TOTP_FIELD}`
}

export const TOTP_FIELD = `<label class="field">Code from your authenticator app
<input class="digits" name="totp" type="text" inputmode="numeric" autocomplete="one-time-code" required pattern="[0-9]{6}" maxlength="6"></label>`

// Kairo Cloud sends no mail, so what helps here is whoever runs the server.
const HELP = `<details class="help"><summary>Can’t sign in?</summary>
<p>Kairo Cloud sends no mail, so there is no reset link. Whoever runs the server can set a new password with its account command.</p></details>`

/** `at` is how far along the orbit the dot stands, so each page shows how close signing in is to done. */
export function renderAuthPage(title: string, body: string, at = 22): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${signInStyle()}</style>
</head>
<body>
${orbit(at)}
<main>
${KAIRO_MARK}
<div class="body">
${body}
</div>
</main>
</body>
</html>`
}

export function renderSignInPage(options: {
  request: AuthorizeRequest
  userCode: string
  csrf: string
  email?: string
  error?: string
}): string {
  const { request } = options
  const error = options.error
    ? `<div class="error" role="alert">${escapeHtml(options.error)}</div>`
    : ''
  const isConsole = request.clientId === CONSOLE_CLIENT_ID
  const what = isConsole
    ? renderHeader('Sign in to Kairo Cloud')
    : `${renderHeader('Connect this computer?', 'Compare the code with the one Kairo shows on it.')}
${codeBox(options.userCode)}
<dl>${descriptionRows(request)}</dl>`
  return renderAuthPage(
    'Sign in to Kairo',
    `${what}
${error}
<form method="post" action="/v1/desktop/auth/authorize" autocomplete="on">
${requestFields(request)}
${hidden('csrf', options.csrf)}
${renderCredentialFields(options.email)}
<button type="submit" class="approve" name="decision" value="approve">${isConsole ? 'Sign in' : `${KEY_ICON}The codes match, connect`}</button>
<button type="submit" name="decision" value="deny" formnovalidate>${isConsole ? 'Cancel' : 'Don’t connect'}</button>
</form>
<footer>${isConsole ? HELP : '<span>Started this yourself? If not, don’t connect.</span>'}</footer>`,
    isConsole ? 22 : 66
  )
}

export function renderErrorPage(message: string): string {
  return renderAuthPage(
    'Kairo sign-in error',
    `${renderHeader('Sign-in could not continue')}
<div class="error" role="alert">${escapeHtml(message)}</div>
<p>Return to Kairo and start the sign-in again.</p>`,
    14
  )
}
