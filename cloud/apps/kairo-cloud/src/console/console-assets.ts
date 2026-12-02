import { createHash } from 'node:crypto'

// The console has no build step: the one stylesheet and one script live here as source and are
// served under a content hash, so a cached asset can never pair with a newer page.
export const CONSOLE_CSS = `
:root {
  color-scheme: light dark;
  --bg: #f4f6f8;
  --surface: #ffffff;
  --surface-muted: #eef1f4;
  --text: #161b20;
  --muted: #59636e;
  --border: #d3dae2;
  --strong-border: #b6c1cc;
  --accent: #1f5fd0;
  --accent-text: #ffffff;
  --danger: #b3261e;
  --danger-text: #ffffff;
  --danger-bg: #fbeaea;
  --danger-border: #e6b7b3;
  --ok-bg: #e4f3ea;
  --ok-text: #17603a;
  --warn-bg: #fdf3dd;
  --warn-text: #6f4a00;
  --focus: #1f5fd0;
  --radius: 10px;
  font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
}

@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0f1419;
    --surface: #171d24;
    --surface-muted: #1f262e;
    --text: #e8edf2;
    --muted: #a7b3c0;
    --border: #2a333d;
    --strong-border: #3b4753;
    --accent: #8ab4ff;
    --accent-text: #0b1220;
    --danger: #ff9aa2;
    --danger-text: #2a0508;
    --danger-bg: #3a1d22;
    --danger-border: #6b2b35;
    --ok-bg: #12301f;
    --ok-text: #9fe0b5;
    --warn-bg: #33280c;
    --warn-text: #f3ce7d;
    --focus: #8ab4ff;
  }
}

*, *::before, *::after { box-sizing: border-box; }
html { background: var(--bg); }
body { margin: 0; min-height: 100vh; background: var(--bg); color: var(--text); }
h1 { font-size: 24px; line-height: 1.25; margin: 0 0 6px; }
h2 { font-size: 17px; line-height: 1.3; margin: 0; }
h3 { font-size: 15px; margin: 0 0 6px; }
p { margin: 0 0 10px; }
a { color: var(--accent); }
a:hover { text-decoration-thickness: 2px; }
code, .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.92em; }
:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }

.skip-link {
  position: absolute;
  left: -9999px;
  top: 8px;
  z-index: 10;
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--surface);
  color: var(--text);
  border: 1px solid var(--strong-border);
}
.skip-link:focus { left: 8px; }

.app-header {
  border-bottom: 1px solid var(--border);
  background: var(--surface);
}
.masthead {
  display: flex;
  align-items: center;
  gap: 10px;
  width: min(1240px, 100% - 48px);
  margin: 0 auto;
  padding: 18px 0 6px;
}
.wordmark { font-weight: 700; letter-spacing: 0.2px; }
.badge {
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--muted);
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 1px 8px;
}
.session {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 10px;
  color: var(--muted);
  font-size: 13px;
}
.console-nav {
  width: min(1240px, 100% - 48px);
  margin: 0 auto;
  display: flex;
  flex-wrap: wrap;
  gap: 2px;
  padding-bottom: 10px;
}
.console-nav a {
  color: var(--muted);
  text-decoration: none;
  padding: 7px 11px;
  border-radius: 8px;
  border: 1px solid transparent;
}
.console-nav a:hover { color: var(--text); background: var(--surface-muted); }
.console-nav a[aria-current="page"] {
  color: var(--text);
  background: var(--surface-muted);
  border-color: var(--border);
  font-weight: 600;
}

main {
  width: min(1240px, 100% - 48px);
  margin: 0 auto;
  padding: 26px 0 64px;
}
.page-head { margin-bottom: 22px; }
.lede { color: var(--muted); max-width: 78ch; margin: 0; }

.stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 12px;
  margin: 0 0 22px;
}
.stat {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 14px 16px;
}
.stat dt { color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; }
.stat dd { margin: 4px 0 0; font-size: 22px; font-weight: 650; }

.panel {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  margin: 0 0 20px;
  overflow: hidden;
}
.panel-head {
  display: flex;
  align-items: baseline;
  gap: 12px;
  flex-wrap: wrap;
  padding: 14px 16px;
  border-bottom: 1px solid var(--border);
}
.panel-note { color: var(--muted); font-size: 13px; margin-left: auto; }
.panel-body { padding: 14px 16px; }
.panel-body > :last-child { margin-bottom: 0; }
.panel-error {
  margin: 14px 16px;
  padding: 12px 14px;
  border-radius: 8px;
  background: var(--danger-bg);
  border: 1px solid var(--danger-border);
  color: var(--danger);
}
.panel-empty { padding: 16px; color: var(--muted); }

.pill {
  display: inline-block;
  padding: 1px 8px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  background: var(--surface-muted);
  color: var(--muted);
  border: 1px solid var(--border);
  white-space: nowrap;
}
.pill.ok { background: var(--ok-bg); color: var(--ok-text); border-color: transparent; }
.pill.warn { background: var(--warn-bg); color: var(--warn-text); border-color: transparent; }
.pill.danger { background: var(--danger-bg); color: var(--danger); border-color: var(--danger-border); }
.muted { color: var(--muted); }
.stack { display: grid; gap: 2px; }
.list { margin: 0; padding-left: 18px; }
.list li { margin: 0 0 3px; }
.list li:last-child { margin-bottom: 0; }

.table-wrap { width: 100%; }
table { width: 100%; border-collapse: collapse; }
caption { text-align: left; color: var(--muted); font-size: 13px; padding: 0 0 8px; }
th, td { text-align: left; vertical-align: top; padding: 10px 16px; border-top: 1px solid var(--border); }
thead th {
  border-top: 0;
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
  background: var(--surface-muted);
}
tbody tr:first-child td { border-top: 0; }
td .button { margin-top: 0; }

.button,
button {
  font: inherit;
  color: var(--text);
  background: var(--surface);
  border: 1px solid var(--strong-border);
  border-radius: 8px;
  padding: 7px 12px;
  cursor: pointer;
}
button:hover, .button:hover { background: var(--surface-muted); }
button:disabled { opacity: 0.55; cursor: not-allowed; }
.button.primary, button.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-text); }
.button.danger, button.danger { background: var(--danger); border-color: var(--danger); color: var(--danger-text); }
.button.quiet, button.quiet { border-color: transparent; background: transparent; color: var(--accent); }
.actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }

dialog {
  width: min(440px, calc(100vw - 32px));
  border: 1px solid var(--strong-border);
  border-radius: 12px;
  background: var(--surface);
  color: var(--text);
  padding: 0;
  box-shadow: 0 18px 50px rgb(0 0 0 / 0.28);
}
dialog::backdrop { background: rgb(0 0 0 / 0.5); }
dialog form { padding: 20px; }
dialog h2 { margin-bottom: 8px; }
dialog p { color: var(--muted); }
dialog .actions { margin-top: 18px; justify-content: flex-end; }
.dialog-field { margin: 14px 0 0; }
.dialog-field label { display: block; font-size: 13px; font-weight: 600; margin-bottom: 5px; }
.dialog-field input {
  width: 100%;
  padding: 9px 10px;
  border-radius: 8px;
  border: 1px solid var(--strong-border);
  background: var(--bg);
  color: var(--text);
  font: inherit;
}
.dialog-error {
  margin: 12px 0 0;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--danger-bg);
  border: 1px solid var(--danger-border);
  color: var(--danger);
}
[hidden] { display: none !important; }

footer {
  width: min(1240px, 100% - 48px);
  margin: 0 auto;
  padding: 0 0 32px;
  color: var(--muted);
  font-size: 13px;
}
.visually-hidden {
  position: absolute !important;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

@media (max-width: 760px) {
  .masthead, .console-nav, main, footer { width: calc(100% - 28px); }
  main { padding-top: 18px; }
  .masthead { flex-wrap: wrap; padding-top: 14px; }
  .session { width: 100%; margin-left: 0; }
  .console-nav a { padding: 6px 8px; }
  .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }

  table.responsive, table.responsive tbody, table.responsive tr, table.responsive td { display: block; width: 100%; }
  table.responsive thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  table.responsive tr {
    border-top: 1px solid var(--border);
    padding: 8px 0;
  }
  table.responsive tbody tr:first-child { border-top: 0; }
  table.responsive td { border: 0; padding: 6px 16px; }
  table.responsive td::before {
    content: attr(data-label);
    display: block;
    color: var(--muted);
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }
  table.responsive td.cell-actions::before { content: none; }
  table.responsive td.cell-actions { padding-top: 8px; }
  .panel-note { margin-left: 0; }
}
`

// No inline handlers anywhere: behaviour is bound from this external file only.
export const CONSOLE_CLIENT_JS = `
(function (root) {
  'use strict'

  var MESSAGES = {
    csrf: 'The security token was rejected. Reload the page and try again.',
    step_up_required: 'Enter your authenticator code to confirm.',
    step_up_invalid: 'That code is not valid any more. Enter the current code from your authenticator.',
    unauthorized: 'Your console session has ended. Sign in again.',
    artifact_not_found: 'That artifact no longer exists. Reload the page.',
    machine_not_found: 'That machine no longer exists. Reload the page.',
    internal: 'The server could not complete that action. Try again.',
    payload_too_large: 'The request was too large. Try again.',
    operator_only: 'That action is only available to operators.'
  }

  function messageFor(code) {
    return MESSAGES[code] || 'The action failed (' + code + '). Try again.'
  }

  async function submitAction(fetchImpl, options) {
    var response
    try {
      response = await fetchImpl(options.url, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'content-type': 'application/json',
          'accept': 'application/json',
          'x-kairo-csrf': options.csrfToken
        },
        body: JSON.stringify({ totp: options.totp })
      })
    } catch (error) {
      return {
        ok: false,
        code: 'network',
        message: 'Could not reach the console. Check your connection and try again.',
        retryable: true
      }
    }
    var payload = null
    try {
      payload = await response.json()
    } catch (error) {
      payload = null
    }
    if (!response.ok) {
      var code = payload && typeof payload.error === 'string' ? payload.error : 'internal'
      return {
        ok: false,
        code: code,
        message: messageFor(code),
        retryable: response.status >= 500 || code === 'internal'
      }
    }
    return { ok: true, body: payload }
  }

  function csrfTokenOf(doc) {
    var meta = doc.querySelector('meta[name="csrf-token"]')
    return meta ? meta.getAttribute('content') || '' : ''
  }

  function setBusy(form, busy) {
    var buttons = form.querySelectorAll('button')
    for (var index = 0; index < buttons.length; index += 1) {
      var button = buttons[index]
      var idle = button.getAttribute('data-idle-label')
      if (busy) {
        if (button.getAttribute('type') === 'submit') {
          button.setAttribute('data-idle-label', button.textContent || 'Working…')
          button.textContent = 'Working…'
        }
      } else if (idle !== null) {
        button.textContent = idle
      }
      button.disabled = busy
    }
    form.setAttribute('aria-busy', busy ? 'true' : 'false')
  }

  function setRetryVisible(form, visible) {
    var retry = form.querySelector('[data-action-retry]')
    if (retry) retry.hidden = !visible
  }

  function showError(form, message) {
    var box = form.querySelector('[data-action-error]')
    if (!box) return
    box.textContent = message
    box.hidden = false
    setRetryVisible(form, true)
  }

  function clearError(form) {
    var box = form.querySelector('[data-action-error]')
    if (!box) return
    box.textContent = ''
    box.hidden = true
    setRetryVisible(form, false)
  }

  function announce(doc, message) {
    var live = doc.getElementById('console-live')
    if (live) live.textContent = message
  }

  function dialogOf(form) {
    return form.closest ? form.closest('dialog') : null
  }

  function applySuccess(doc, form) {
    var rowId = form.getAttribute('data-row')
    if (rowId) {
      var row = doc.getElementById(rowId)
      if (row) {
        var label = form.getAttribute('data-success-status') || 'Done.'
        var status = row.querySelector('[data-row-status]')
        if (status) status.textContent = label
        var state = row.querySelector('[data-live-state]')
        if (state) {
          state.textContent = label
          state.className = 'pill danger'
        }
        row.setAttribute('data-state', 'done')
      }
    }
    var dialog = dialogOf(form)
    if (dialog && dialog.id) {
      var opener = doc.querySelector('[data-dialog-open="' + dialog.id + '"]')
      if (opener) {
        opener.disabled = true
        opener.textContent = form.getAttribute('data-success-button') || 'Done'
      }
      if (dialog.close) dialog.close()
    }
    announce(doc, form.getAttribute('data-success-message') || 'Done.')
  }

  async function runAction(doc, form, fetchImpl) {
    var input = form.querySelector('input[name="totp"]')
    var code = input ? input.value.trim() : ''
    if (!code) {
      showError(form, messageFor('step_up_required'))
      if (input && input.focus) input.focus()
      return
    }
    clearError(form)
    setBusy(form, true)
    var result = await submitAction(fetchImpl, {
      url: form.getAttribute('action') || '',
      csrfToken: csrfTokenOf(doc),
      totp: code
    })
    setBusy(form, false)
    if (result.ok) {
      if (input) input.value = ''
      applySuccess(doc, form)
      return
    }
    showError(form, result.message)
    if (input && input.focus) input.focus()
  }

  function initConsole(doc, fetchImpl) {
    var index
    var openers = doc.querySelectorAll('[data-dialog-open]')
    for (index = 0; index < openers.length; index += 1) {
      (function (button) {
        button.addEventListener('click', function () {
          var dialog = doc.getElementById(button.getAttribute('data-dialog-open'))
          if (dialog && dialog.showModal) dialog.showModal()
        })
      })(openers[index])
    }
    var closers = doc.querySelectorAll('[data-dialog-close]')
    for (index = 0; index < closers.length; index += 1) {
      (function (button) {
        button.addEventListener('click', function () {
          var dialog = button.closest ? button.closest('dialog') : null
          if (dialog && dialog.close) dialog.close()
        })
      })(closers[index])
    }
    var forms = doc.querySelectorAll('form[data-console-action]')
    for (index = 0; index < forms.length; index += 1) {
      (function (form) {
        form.addEventListener('submit', function (event) {
          if (event && event.preventDefault) event.preventDefault()
          void runAction(doc, form, fetchImpl)
        })
        var retry = form.querySelector('[data-action-retry]')
        if (retry) {
          retry.addEventListener('click', function () {
            void runAction(doc, form, fetchImpl)
          })
        }
      })(forms[index])
    }
    var signOut = doc.querySelector('[data-signout]')
    if (signOut) {
      signOut.addEventListener('click', async function () {
        signOut.disabled = true
        var response = null
        try {
          response = await fetchImpl('/admin/sign-out', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'x-kairo-csrf': csrfTokenOf(doc) }
          })
        } catch (error) {
          response = null
        }
        if (response && response.ok) {
          root.location.assign('/admin/login')
          return
        }
        signOut.disabled = false
        announce(doc, 'Could not sign out. Try again.')
      })
    }
  }

  root.KairoConsole = {
    initConsole: initConsole,
    submitAction: submitAction,
    messageFor: messageFor
  }

  if (root.document) {
    var start = function () {
      initConsole(root.document, root.fetch.bind(root))
    }
    if (root.document.readyState === 'loading') {
      root.document.addEventListener('DOMContentLoaded', start)
    } else {
      start()
    }
  }
})(typeof window !== 'undefined' ? window : globalThis)
`

const digest = (source: string): string => createHash('sha256').update(source).digest('hex').slice(0, 12)

export const CONSOLE_CSS_PATH = `/admin/assets/console-${digest(CONSOLE_CSS)}.css`
export const CONSOLE_JS_PATH = `/admin/assets/console-${digest(CONSOLE_CLIENT_JS)}.js`

export type ConsoleAsset = Readonly<{ body: string; contentType: string }>

export const CONSOLE_ASSETS: ReadonlyMap<string, ConsoleAsset> = new Map([
  [
    CONSOLE_CSS_PATH.slice('/admin/assets/'.length),
    { body: CONSOLE_CSS, contentType: 'text/css; charset=utf-8' }
  ],
  [
    CONSOLE_JS_PATH.slice('/admin/assets/'.length),
    { body: CONSOLE_CLIENT_JS, contentType: 'text/javascript; charset=utf-8' }
  ]
])
