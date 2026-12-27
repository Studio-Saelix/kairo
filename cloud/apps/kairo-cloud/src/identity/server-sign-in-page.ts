import {
  TOTP_FIELD,
  codeBox,
  escapeHtml,
  platformLabel,
  renderAuthPage,
  renderCredentialFields,
  renderHeader
} from './authorize-page.js'
import { KEY_ICON } from './auth-page-look.js'
import type { OpenServerRequest } from './server-sign-in-store.js'

type Fields = Readonly<Record<string, string>>

function hidden(fields: Fields): string {
  return Object.entries(fields)
    .map(([name, value]) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`)
    .join('')
}

function errorBox(error: string | undefined): string {
  return error === undefined ? '' : `<div class="error" role="alert">${escapeHtml(error)}</div>`
}

/** Says nothing about the request: who may know what it is depends on who signs in. */
export function renderServerSignInFirst(options: {
  path: string
  fields: Fields
  email?: string
  error?: string
}): string {
  return renderAuthPage(
    'Sign in to Kairo',
    `${renderHeader('A computer wants to join Kairo Cloud', 'Sign in to see which one. Signing in doesn’t let it join.')}
${errorBox(options.error)}
<form method="post" action="${escapeHtml(options.path)}" autocomplete="on">
${hidden(options.fields)}
${renderCredentialFields(options.email)}
<button type="submit" class="approve" name="action" value="sign-in">Sign in</button>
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
    ? renderHeader(
        'Let this computer join?',
        `You started this from Kairo on <strong>${escapeHtml(startedFrom.machineName ?? 'one of your computers')}</strong>. Check that Kairo shows the same code.`
      )
    : `${renderHeader('Let this computer join?')}
<div class="warning" role="note"><strong>None of your computers asked for this.</strong> Go on only if you started it yourself, on the server. If someone sent you this link, refuse.</div>`
  const rows: [string, string][] = [
    ['Calls itself', name],
    ['System', platformLabel(request.machinePlatform)],
    ['Joins', escapeHtml(account.email)]
  ]
  const leaves =
    request.previousUserId !== null && request.previousUserId !== account.id
      ? '<p>It says it is signed in to another account. It will leave that one.</p>'
      : ''
  return renderAuthPage(
    'Let a computer join Kairo Cloud',
    `${lede}
${startedFrom ? codeBox(request.userCode) : ''}
${errorBox(options.error)}
<dl>${rows.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>
<p>It will report its work, take events for its bots, and share artifacts and skills as you. It can’t open this console or reach your other computers.</p>
${leaves}
<form method="post" action="${escapeHtml(options.path)}" autocomplete="off">
${hidden(options.fields)}
${
  startedFrom
    ? ''
    : `<label class="field">Code on the server’s screen
<input class="digits" name="user_code" type="text" autocapitalize="characters" spellcheck="false" required maxlength="16" placeholder="XXXX-XXXX"></label>`
}
${options.codeGiven ? '' : TOTP_FIELD}
<button type="submit" class="approve" name="action" value="approve">${KEY_ICON}Let it join</button>
<button type="submit" name="action" value="refuse" formnovalidate>Refuse</button>
</form>`,
    66
  )
}

export function renderServerSignInDone(title: string, message: string): string {
  return renderAuthPage(title, renderHeader(escapeHtml(title), escapeHtml(message)), 100)
}
