import { escapeHtml, renderAuthPage } from './authorize-page.js'
import type { OpenServerRequest } from './server-sign-in-store.js'

const PLATFORMS: Record<string, string> = { macos: 'macOS', linux: 'Linux', windows: 'Windows' }

type Fields = Readonly<Record<string, string>>

function hidden(fields: Fields): string {
  return Object.entries(fields)
    .map(([name, value]) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`)
    .join('')
}

function errorBox(error: string | undefined): string {
  return error === undefined ? '' : `<div class="error" role="alert">${escapeHtml(error)}</div>`
}

const TOTP_FIELD = `<label for="totp">Code from your authenticator app</label>
<input id="totp" name="totp" type="text" inputmode="numeric" autocomplete="one-time-code" required pattern="[0-9]{6}" maxlength="6">`

/** Says nothing about the request: who may know what it is depends on who signs in. */
export function renderServerSignInFirst(options: {
  path: string
  fields: Fields
  email?: string
  error?: string
}): string {
  return renderAuthPage(
    'Sign in to Kairo',
    `<h1>A computer wants to join Kairo Cloud</h1>
<p>Sign in to see which one. Signing in doesn’t let it join.</p>
${errorBox(options.error)}
<form method="post" action="${escapeHtml(options.path)}" autocomplete="on">
${hidden(options.fields)}
<label for="email">Email</label>
<input id="email" name="email" type="email" autocomplete="username" required maxlength="254" value="${escapeHtml(options.email ?? '')}">
<label for="password">Password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required maxlength="1024">
${TOTP_FIELD}
<div class="row"><button type="submit" class="approve" name="action" value="sign-in">Sign in</button></div>
</form>`
  )
}

export function renderServerApproval(options: {
  path: string
  fields: Fields
  request: OpenServerRequest
  account: { id: string; email: string }
  /** The authenticator code was just given to sign in, so it isn't asked for twice. */
  codeGiven: boolean
  /** Null unless one of this account's own machines started the request. */
  startedFrom: { machineName: string | null } | null
  error?: string
}): string {
  const { request, account, startedFrom } = options
  const name = escapeHtml(request.machineLabel)
  const lede = startedFrom
    ? `<p>You started this from Kairo on <strong>${escapeHtml(startedFrom.machineName ?? 'one of your computers')}</strong>. Check that Kairo shows the same code.</p>`
    : `<div class="warning" role="note"><strong>None of your computers asked for this.</strong> Go on only if you started it yourself, on the server. If someone sent you this link, refuse.</div>`
  const rows: Array<[string, string]> = [
    ...(startedFrom
      ? [['Code', `<span class="code">${escapeHtml(request.userCode)}</span>`] satisfies [string, string]]
      : []),
    ['Calls itself', name],
    ['System', escapeHtml(PLATFORMS[request.machinePlatform] ?? request.machinePlatform)],
    ['Joins', escapeHtml(account.email)]
  ]
  const leaves =
    request.previousUserId !== null && request.previousUserId !== account.id
      ? '<p>It says it is signed in to another account. It will leave that one.</p>'
      : ''
  return renderAuthPage(
    'Let a computer join Kairo Cloud',
    `<h1>Let this computer join?</h1>
${lede}
${errorBox(options.error)}
<dl>${rows.map(([label, value]) => `<dt>${label}</dt><dd>${value}</dd>`).join('')}</dl>
<p>It will report its work, take events for its bots, and share artifacts and skills as you. It can’t open this console or reach your other computers.</p>
${leaves}
<form method="post" action="${escapeHtml(options.path)}" autocomplete="off">
${hidden(options.fields)}
${
  startedFrom
    ? ''
    : `<label for="user_code">Code on the server’s screen</label>
<input id="user_code" name="user_code" type="text" autocapitalize="characters" spellcheck="false" required maxlength="16" placeholder="XXXX-XXXX">`
}
${options.codeGiven ? '' : TOTP_FIELD}
<div class="row">
<button type="submit" class="approve" name="action" value="approve">Let it join</button>
<button type="submit" name="action" value="refuse" formnovalidate>Refuse</button>
</div>
</form>`
  )
}

export function renderServerSignInDone(title: string, message: string): string {
  return renderAuthPage(title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>`)
}
