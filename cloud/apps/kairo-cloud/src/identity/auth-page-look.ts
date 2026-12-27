import { consoleFontPath } from '../console/console-assets.js'

// The look of the pages before the console: its own sky, glass and type, in one inline style.
const LIGHT = `--ink: #111413; --mid: #3f4441; --card: #fff; --bg: #f1f3f2; --accent: #067f7b; --fill: #06706c; --on: #fff;
    --glow-1: #ddeeeb; --glow-2: #e5e9f4; --glow-3: #f2e8ed; --glow-4: #f5eee2; --star: #53fff1;
    --glass: linear-gradient(160deg, rgb(255 255 255 / 0.74), rgb(255 255 255 / 0.52));
    --inset: rgb(255 255 255 / 0.55); --button: rgb(255 255 255 / 0.72); --shine: #fff; --shadow: 24 44 54;
    --bad: #98241d; --warn: #744500;`
const DARK = `--ink: #f0f2f1; --mid: #a9b0ac; --card: #141818; --bg: #090c0c; --accent: #46e8dc; --fill: #46e8dc; --on: #06211f;
    --glow-1: #0c1e1d; --glow-2: #121526; --glow-3: #1c141e; --glow-4: #0e1a1e; --star: #53fff1;
    --glass: linear-gradient(160deg, rgb(36 40 40 / 0.78), rgb(20 24 24 / 0.6));
    --inset: rgb(0 0 0 / 0.22); --button: rgb(255 255 255 / 0.06); --shine: rgb(255 255 255 / 0.16); --shadow: 0 0 0;
    --bad: #ff9d92; --warn: #f1b45c;`
const PATH = 'M-60 760C300 660 560 250 1010 130 1200 80 1380 110 1500 190'

const STYLE = `
  :root { color-scheme: light dark; ${LIGHT} }
  @media (prefers-color-scheme: dark) { :root { ${DARK} } }
  * { box-sizing: border-box; margin: 0; }
  body { display: grid; min-height: 100vh; padding: 24px 16px; background: var(--bg); color: var(--ink); font: 14px/1.5 Geist, system-ui, sans-serif; place-items: center; }
  body::before { content: ""; position: fixed; inset: 0; background: linear-gradient(118deg, transparent 30%, color-mix(in srgb, var(--glow-4) 70%, transparent) 47%, transparent 58%), radial-gradient(70% 90% at 0 0, var(--glow-1), transparent 72%), radial-gradient(60% 80% at 100% 4%, var(--glow-2), transparent 74%), radial-gradient(75% 80% at 92% 100%, var(--glow-3), transparent 76%), radial-gradient(60% 70% at 4% 100%, var(--glow-4), transparent 74%); }
  .orbit { position: fixed; inset: 0; width: 100%; height: 100%; pointer-events: none; }
  .orbit path { fill: none; stroke: url(#line); stroke-width: 1.5; vector-effect: non-scaling-stroke; }
  .orbit circle { fill: var(--accent); filter: drop-shadow(0 0 9px color-mix(in srgb, var(--star) 85%, transparent)); offset-path: path("${PATH}"); offset-rotate: 0deg; }
  main { position: relative; width: min(392px, 100%); padding: 30px 30px 24px; border-radius: 11px; background: var(--glass); backdrop-filter: blur(30px) saturate(1.6); box-shadow: 0 0 0 0.5px color-mix(in srgb, var(--ink) 7%, transparent), inset 0 1px 0 var(--shine), 0 40px 90px -40px rgb(var(--shadow) / 0.5), 0 8px 30px -12px rgb(var(--shadow) / 0.16); }
  .mark { display: block; height: 34px; margin-bottom: 26px; }
  .mark .path { color: var(--accent); }
  .body, form { display: grid; gap: 14px; }
  .body { animation: rise 0.32s cubic-bezier(0.22, 1, 0.36, 1); }
  @keyframes rise { from { opacity: 0; transform: translateY(4px); } }
  @media (prefers-reduced-motion: reduce) { .body { animation: none; } }
  h1 { font-size: 24px; font-weight: 480; letter-spacing: -0.025em; line-height: 1.25; }
  header p { margin-top: 5px; }
  p { color: var(--mid); }
  p strong { color: var(--ink); font-weight: 500; }
  .code { display: flex; height: 72px; align-items: center; justify-content: center; gap: 12px; border-radius: 8px; color: var(--ink); font: 27px/1.5 ui-monospace, monospace; letter-spacing: 0.12em; }
  .code i { width: 9px; height: 2px; border-radius: 1px; background: var(--mid); font-size: 0; }
  .code, input { background: var(--inset); box-shadow: inset 0 1px 2px rgb(var(--shadow) / 0.13), inset 0 0 0 0.5px color-mix(in srgb, var(--ink) 10%, transparent), 0 1px 0 color-mix(in srgb, var(--shine) 70%, transparent); }
  dl div { display: flex; justify-content: space-between; gap: 14px; padding: 4px 0; }
  dt { color: var(--mid); }
  dd { overflow-wrap: anywhere; text-align: right; }
  .field { display: grid; gap: 6px; color: var(--mid); font-size: 13px; }
  input { width: 100%; height: 44px; padding: 0 12px; border: 0; border-radius: 6px; color: var(--ink); font: inherit; font-size: 15px; }
  input.digits { font: 500 20px/1 ui-monospace, monospace; letter-spacing: 0.42em; }
  button { display: inline-flex; width: 100%; height: 44px; align-items: center; justify-content: center; gap: 9px; border: 0; border-radius: 6px; background: var(--button); box-shadow: inset 0 1px 0 var(--shine), 0 0 0 0.5px color-mix(in srgb, var(--ink) 9%, transparent), 0 1px 2px rgb(var(--shadow) / 0.07), 0 8px 16px -12px rgb(var(--shadow) / 0.22); color: var(--ink); cursor: pointer; font: inherit; }
  /* The approving button comes first in the page because Enter presses the first one. */
  button.approve { background: var(--fill); box-shadow: none; color: var(--on); }
  button + button { margin-top: -5px; }
  button svg { fill: none; stroke: currentcolor; stroke-linecap: round; stroke-linejoin: round; stroke-width: 1.6; }
  :focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
  footer { padding-top: 3px; color: var(--mid); font-size: 13px; }
  .help { text-align: right; }
  .help p { margin-top: 6px; text-align: left; }
  summary { cursor: pointer; list-style: none; text-decoration: underline; text-decoration-color: color-mix(in srgb, var(--mid) 45%, transparent); text-underline-offset: 3px; }
  .warning, .error { padding: 10px 12px; border-radius: 8px; background: color-mix(in srgb, currentcolor 8%, transparent); }
  .warning { color: var(--warn); }
  .error { color: var(--bad); }
  @media (max-width: 600px) { main { padding: 26px 22px 20px; } input { font-size: 16px; } }
`

let style: string | undefined

export function signInStyle(): string {
  if (style === undefined) {
    const font = consoleFontPath()
    style =
      font === null
        ? STYLE
        : `@font-face { font-family: Geist; font-weight: 100 900; font-display: swap; src: url("${font}") format("woff2"); }${STYLE}`
  }
  return style
}

export function orbit(at: number): string {
  return `<svg class="orbit" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><defs><linearGradient id="line" x1="0" x2="1"><stop offset="0" stop-color="var(--accent)" stop-opacity="0"/><stop offset=".45" stop-color="var(--accent)" stop-opacity=".5"/><stop offset="1" stop-color="var(--accent)" stop-opacity="0"/></linearGradient></defs><path d="${PATH}"/><circle r="6" style="offset-distance: ${at}%"/></svg>`
}

export const KEY_ICON =
  '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 11a4 4 0 1 0 0 8 4 4 0 0 0 0-8M11 12.5 20 4M16.5 7.5l2.5 2.5M14 10l1.5 1.5"/></svg>'

export const KAIRO_MARK = `<svg class="mark" height="34" viewBox="0 0 218 165" fill="none" role="img" aria-label="Kairo Cloud"><g transform="translate(7 7)"><path d="M27 82C41 61 73 42 108 24 141 7 173 4 190 18" stroke="currentColor" stroke-width="7" stroke-linecap="round" opacity=".45"/><g fill="currentColor"><path d="M66 22h30v89l-30 34z"/><path d="m109 87 72 52h-42l-47-34z" opacity=".6"/><path d="m66 105 69-62h38L66 145z"/></g><g class="path"><path d="M27 82C1 112 9 132 40 132c35 1 89-24 127-58 24-22 38-43 23-56" stroke="currentColor" stroke-width="8" stroke-linecap="round"/><circle cx="190" cy="18" r="11" fill="currentColor"/></g></g></svg>`
