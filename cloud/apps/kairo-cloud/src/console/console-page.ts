import { escapeHtml } from '../identity/authorize-page.js'

// The console shell loads nothing: no images, fonts or CDNs. Inline styles are allowed so the
// placeholder needs no asset pipeline; scripts must come from this origin.
export const CONSOLE_CSP = [
  "default-src 'none'",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ')

export const CONSOLE_HEADERS: Record<string, string> = {
  'Content-Security-Policy': CONSOLE_CSP,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store'
}

const STYLE = `
  :root { color-scheme: light dark; }
  body { font: 15px/1.5 system-ui, sans-serif; margin: 0; min-height: 100vh; background: #101418; color: #e8edf2; }
  main { width: min(760px, calc(100vw - 48px)); margin: 48px auto; background: #171d24; border: 1px solid #2a333d; border-radius: 12px; padding: 28px; }
  h1 { font-size: 20px; margin: 0 0 8px; }
  p { margin: 0 0 12px; color: #aab6c2; }
  code { font: 13px ui-monospace, monospace; color: #e8edf2; }
  .error { background: #3a1d22; border: 1px solid #6b2b35; color: #ffd9df; padding: 10px 12px; border-radius: 8px; margin-bottom: 16px; }
`

export function renderConsoleShell(options: {
  email: string
  displayName: string | null
  csrfToken: string
}): string {
  const name = options.displayName ? `<strong>${escapeHtml(options.displayName)}</strong> (${escapeHtml(options.email)})` : `<strong>${escapeHtml(options.email)}</strong>`
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="csrf-token" content="${escapeHtml(options.csrfToken)}">
<title>Kairo Cloud console</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<h1>Kairo Cloud console</h1>
<p>Signed in as ${name}.</p>
<p>This is the console shell. The read pages are built next; the JSON API under <code>/admin/api</code> is live.</p>
<p>Every non-GET request must send <code>X-Kairo-CSRF</code> with the token above and an <code>Origin</code> of this deployment.</p>
</main>
</body>
</html>`
}

export function renderConsoleError(message: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Kairo Cloud console</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<h1>Console could not continue</h1>
<div class="error" role="alert">${escapeHtml(message)}</div>
<p><a href="/admin/login">Start again</a></p>
</main>
</body>
</html>`
}
