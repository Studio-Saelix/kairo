import { escapeHtml } from '../identity/authorize-page.js'
import type { ConsoleAssets } from './console-assets.js'

export type ConsoleSessionInfo = Readonly<{
  email: string
  displayName: string | null
  team: string
}>

function meta(name: string, content: string): string {
  return `<meta name="${name}" content="${escapeHtml(content)}">`
}

export function renderConsoleShell(options: {
  assets: ConsoleAssets
  session: ConsoleSessionInfo
  csrfToken: string
  operator: boolean
}): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
${meta('csrf-token', options.csrfToken)}
${meta('console-email', options.session.email)}
${meta('console-name', options.session.displayName ?? '')}
${meta('console-team', options.session.team)}
${meta('console-operator', options.operator ? 'true' : 'false')}
<title>Kairo Cloud</title>
<link rel="stylesheet" href="${options.assets.stylesheetPath}">
<script src="${options.assets.scriptPath}" defer></script>
</head>
<body>
<a class="skip-link" href="#main">Skip to content</a>
<div id="console-root"></div>
<noscript><p class="plain-page">Kairo Cloud needs JavaScript to show this page.</p></noscript>
</body>
</html>`
}

export function renderConsoleError(assets: ConsoleAssets, message: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Kairo Cloud</title>
<link rel="stylesheet" href="${assets.stylesheetPath}">
</head>
<body>
<main class="plain-page">
<h1>Kairo Cloud could not continue</h1>
<p role="alert">${escapeHtml(message)}</p>
<p><a href="/admin/login">Start again</a></p>
</main>
</body>
</html>`
}
