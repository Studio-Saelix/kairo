import type { AuthorizeRequest } from './authorize-request.js'

// No inline script anywhere; styles are the only inline resource and form posts stay same-origin.
export const AUTH_PAGE_CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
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
  for (const character of seed) hash = (hash * 31 + character.charCodeAt(0)) >>> 0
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

const STYLE = `
  :root { color-scheme: light dark; }
  body { font: 15px/1.5 system-ui, sans-serif; margin: 0; min-height: 100vh; display: grid; place-items: center; background: #101418; color: #e8edf2; }
  main { width: min(478px, calc(100% - 24px)); box-sizing: border-box; background: #171d24; border: 1px solid #2a333d; border-radius: 12px; padding: 28px; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  p { margin: 0 0 16px; color: #aab6c2; }
  .code { font: 600 20px/1 ui-monospace, monospace; letter-spacing: 2px; color: #e8edf2; }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 12px; margin: 16px 0; font-size: 13px; }
  dt { color: #8795a3; } dd { margin: 0; overflow-wrap: anywhere; }
  label { display: block; margin: 12px 0 4px; font-size: 13px; color: #c6d0da; }
  input { width: 100%; box-sizing: border-box; padding: 9px 10px; border-radius: 8px; border: 1px solid #33404c; background: #0f1419; color: inherit; font: inherit; }
  /* The approving button comes first in the page because Enter presses the first one. */
  .row { display: flex; flex-direction: row-reverse; gap: 10px; margin-top: 20px; }
  button { flex: 1; padding: 10px 14px; border-radius: 8px; border: 1px solid #33404c; background: #1f2933; color: inherit; cursor: pointer; font: inherit; }
  button.approve { background: #2563eb; border-color: #2563eb; color: #fff; }
  .warning { background: #33290f; border: 1px solid #6b5520; color: #ffe9b8; padding: 10px 12px; border-radius: 8px; margin: 12px 0 16px; }
  .error { background: #3a1d22; border: 1px solid #6b2b35; color: #ffd9df; padding: 10px 12px; border-radius: 8px; margin-bottom: 16px; }
`

function hidden(name: string, value: string | undefined): string {
  return value === undefined ? '' : `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`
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

function descriptionRows(request: AuthorizeRequest, userCode: string): string {
  const rows: Array<[string, string]> = [['Code', `<span class="code">${escapeHtml(userCode)}</span>`]]
  if (request.machineLabel) rows.push(['Device', escapeHtml(request.machineLabel)])
  if (request.machinePlatform) rows.push(['Platform', escapeHtml(request.machinePlatform)])
  if (request.signInFrom) rows.push(['Requested from', escapeHtml(request.signInFrom)])
  rows.push(['Profile', `Kairo desktop (${escapeHtml(request.localProfileId)})`])
  return rows.map(([label, value]) => `<dt>${label}</dt><dd>${value}</dd>`).join('')
}

export function renderAuthPage(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${body}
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
  const error = options.error
    ? `<div class="error" role="alert">${escapeHtml(options.error)}</div>`
    : ''
  return renderAuthPage(
    'Sign in to Kairo',
    `<h1>Approve sign-in</h1>
<p>Sign in and approve to connect this desktop to Kairo Cloud. Signing in alone does not approve it.</p>
${error}
<dl>${descriptionRows(options.request, options.userCode)}</dl>
<form method="post" action="/v1/desktop/auth/authorize" autocomplete="on">
${requestFields(options.request)}
${hidden('csrf', options.csrf)}
<label for="email">Email</label>
<input id="email" name="email" type="email" autocomplete="username" required maxlength="254" value="${escapeHtml(options.email ?? '')}">
<label for="password">Password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required maxlength="1024">
<label for="totp">Authenticator code</label>
<input id="totp" name="totp" type="text" inputmode="numeric" autocomplete="one-time-code" required pattern="[0-9]{6}" maxlength="6">
<div class="row">
<button type="submit" class="approve" name="decision" value="approve">Approve</button>
<button type="submit" name="decision" value="deny" formnovalidate>Deny</button>
</div>
</form>`
  )
}

export function renderErrorPage(message: string): string {
  return renderAuthPage(
    'Kairo sign-in error',
    `<h1>Sign-in could not continue</h1>
<div class="error" role="alert">${escapeHtml(message)}</div>
<p>Return to Kairo and start the sign-in again.</p>`
  )
}
