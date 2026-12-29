export type SkyTheme = Readonly<{
  id: string
  name: string
  set: 'Kairo' | 'Sky hours' | 'Altitude'
  at: string
  stops: readonly [string, string, string, string]
}>

const sky = (id: string, name: string, at: string, stops: SkyTheme['stops']): SkyTheme => ({
  id,
  name,
  set: 'Sky hours',
  at,
  stops
})
const altitude = (id: string, name: string, at: string, stops: SkyTheme['stops']): SkyTheme => ({
  id,
  name,
  set: 'Altitude',
  at,
  stops
})

const KAIRO: SkyTheme = {
  id: 'kairo',
  name: 'Kairo',
  set: 'Kairo',
  at: '',
  stops: ['#0C0D0D', '#2F3A3A', '#5E8F8C', '#53FFF1']
}

export const SKY_THEMES: readonly SkyTheme[] = [
  KAIRO,
  sky('astronomical-dawn', 'Astronomical Dawn', '04:58', [
    '#0B1026',
    '#1B2350',
    '#3A3F7A',
    '#6E5A93'
  ]),
  sky('blue-hour', 'Blue Hour', '06:12', ['#1E2A5A', '#3E5A9A', '#8FA6CF', '#D7C3D3']),
  sky('first-light', 'First Light', '06:47', ['#4B5E9C', '#A58CB8', '#F2A7A0', '#FFD3A5']),
  sky('morning-haze', 'Morning Haze', '08:30', ['#8FB8E0', '#BFD6EC', '#E8EEF3', '#F7EFE2']),
  sky('high-noon', 'High Noon', '12:04', ['#2D7FD3', '#5FA4E8', '#A9CFF3', '#E9F4FD']),
  sky('afternoon-gold', 'Afternoon Gold', '15:40', ['#6FA3D8', '#B9C9D9', '#EBD7B1', '#F6C58A']),
  sky('golden-hour', 'Golden Hour', '17:55', ['#F2C14E', '#F29A4A', '#E8644C', '#A63D55']),
  sky('sunset-fire', 'Sunset Fire', '18:22', ['#2B1B4A', '#8A2F5E', '#E8554A', '#FFB45E']),
  sky('dusk-violet', 'Dusk Violet', '18:48', ['#141B3D', '#3D2C6B', '#8C4F8E', '#E58A86']),
  sky('midnight', 'Midnight', '23:30', ['#04060F', '#0A1024', '#14213F', '#22355E']),
  altitude('sunrise', 'Sunrise', '0 m', ['#FEE2CE', '#FDD2C7', '#FCA3A4', '#E78DA5']),
  altitude('cloud-line', 'Cloud Line', '2 km', ['#B7E3FB', '#ABE0FD', '#B7CAFA', '#E4C3EA']),
  altitude('cruising', 'Cruising', '11 km', ['#64C5FC', '#59BEFD', '#4B9EF4', '#3A86EB']),
  altitude('stratosphere', 'Stratosphere', '50 km', ['#6F96F0', '#628DEC', '#626ACE', '#4854B7']),
  altitude('karman-line', 'Kármán Line', '100 km', ['#21569E', '#174A8D', '#123E82', '#0D306F']),
  altitude('low-orbit', 'Low Orbit', '400 km', ['#1C458E', '#113B7D', '#102C6A', '#0E235E']),
  altitude('pleiades', 'Pleiades', '444 ly', ['#443784', '#322B71', '#252266', '#1C1B5A']),
  altitude('orion-nebula', 'Orion Nebula', '1,344 ly', [
    '#5C3976',
    '#4E2F6A',
    '#2A1E56',
    '#1D164D'
  ]),
  altitude('andromeda', 'Andromeda', '2.5 Mly', ['#283167', '#19234F', '#0A1845', '#061242']),
  altitude('edge-of-light', 'Edge of Light', '13.8 Bly', [
    '#0D1D46',
    '#051333',
    '#02102F',
    '#000B29'
  ])
]

export type Glass = 'quiet' | 'full' | 'off'
export type Mode = 'system' | 'light' | 'dark'
export type Look = Readonly<{ theme: string; followHour: boolean; mode: Mode; glass: Glass }>

export const DEFAULT_LOOK: Look = {
  theme: 'kairo',
  followHour: false,
  mode: 'system',
  glass: 'quiet'
}

type Lch = readonly [lightness: number, chroma: number, hue: number]
type SurfaceColors = Record<
  'bg' | 'side' | 'card' | 'ink' | 'mid' | 'line' | 'fill' | 'on' | 'accent',
  string
>

const toLinear = (value: number): number =>
  value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
const toGamma = (value: number): number =>
  value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055

function channels(hex: string): [number, number, number] {
  return [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255) as [
    number,
    number,
    number
  ]
}

function toHex(values: readonly number[]): string {
  const pairs = values.map((value) =>
    Math.round(Math.min(1, Math.max(0, value)) * 255)
      .toString(16)
      .padStart(2, '0')
  )
  return `#${pairs.join('')}`
}

function mix(from: string, to: string, share: number): string {
  const end = channels(to)
  return toHex(
    channels(from).map((value, index) => value * (1 - share) + (end[index] as number) * share)
  )
}

// OKLab, so a palette keeps its hue while its lightness moves to where text stays readable.
function lchOf(hex: string): Lch {
  const [r, g, b] = channels(hex).map(toLinear) as [number, number, number]
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const lightness = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
  const greenRed = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const blueYellow = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  return [lightness, Math.hypot(greenRed, blueYellow), Math.atan2(blueYellow, greenRed)]
}

function fromLch(lightness: number, chroma: number, hue: number): string {
  for (let reduced = chroma; ; reduced *= 0.92) {
    const greenRed = reduced * Math.cos(hue)
    const blueYellow = reduced * Math.sin(hue)
    const l = (lightness + 0.3963377774 * greenRed + 0.2158037573 * blueYellow) ** 3
    const m = (lightness - 0.1055613458 * greenRed - 0.0638541728 * blueYellow) ** 3
    const s = (lightness - 0.0894841775 * greenRed - 1.291485548 * blueYellow) ** 3
    const rgb = [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
    ]
    const inGamut = rgb.every((value) => value > -0.002 && value < 1.002)
    if (inGamut || reduced < 0.002) {
      return toHex(rgb.map((value) => toGamma(Math.max(0, value))))
    }
  }
}

function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map(toLinear) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(one: string, other: string): number {
  const [low, high] = [luminance(one), luminance(other)].sort((a, b) => a - b) as [number, number]
  return (high + 0.05) / (low + 0.05)
}

const KAIRO_COLORS: Record<'light' | 'dark', SurfaceColors> = {
  light: {
    bg: '#f1f3f2',
    side: '#f6f8f7',
    card: '#ffffff',
    ink: '#111413',
    mid: '#525854',
    line: '#e2e4e1',
    fill: '#06706c',
    on: '#ffffff',
    accent: '#067f7b'
  },
  dark: {
    bg: '#090c0c',
    side: '#0f1313',
    card: '#141818',
    ink: '#f0f2f1',
    mid: '#adb3b1',
    line: '#292e2e',
    fill: '#4be8df',
    on: '#061413',
    accent: '#4be8df'
  }
}
const KAIRO_GLOW = {
  light: ['#c4e8e3', '#d6dcf7', '#f4dbe6', '#fae8cf'],
  dark: ['#0f3331', '#1d2145', '#331d33', '#132c33']
} as const
const KAIRO_EDGE = ['#53fff1', '#9db4ff', '#bfe9ff', '#8ff0df'] as const

// Orange and red stay free for warnings and failures, so they rarely lead a theme.
function leadingStop(theme: SkyTheme): Lch {
  const weight = ([lightness, chroma, hue]: Lch): number => {
    const degrees = ((hue * 180) / Math.PI + 360) % 360
    return chroma * (1 - Math.abs(lightness - 0.55)) * (degrees > 14 && degrees < 50 ? 0.2 : 1)
  }
  return theme.stops.map(lchOf).reduce((best, stop) => (weight(stop) > weight(best) ? stop : best))
}

function surfaceColors(theme: SkyTheme, dark: boolean): SurfaceColors {
  if (theme.id === KAIRO.id) {
    return KAIRO_COLORS[dark ? 'dark' : 'light']
  }
  const [leadLightness, leadChroma, hue] = leadingStop(theme)
  const byLightness = theme.stops.toSorted((a, b) => lchOf(a)[0] - lchOf(b)[0])
  const darkest = byLightness[0] as string
  const lightest = byLightness[3] as string
  const [darkestLightness, darkestChroma, darkestHue] = lchOf(darkest)
  const [lightestLightness, lightestChroma, lightestHue] = lchOf(lightest)

  let muted: string
  let hover: string
  const colors: SurfaceColors = dark
    ? {
        bg: fromLch(0.165, 0.016, hue),
        side: fromLch(0.19, 0.02, hue),
        card: fromLch(0.212, 0.022, hue),
        ink: fromLch(0.955, 0.006, hue),
        mid: fromLch(0.76, 0.018, hue),
        line: fromLch(0.31, 0.026, hue),
        fill: '',
        on: '',
        accent: ''
      }
    : {
        bg: fromLch(0.985, 0.004, hue),
        side: fromLch(0.968, 0.009, hue),
        card: '#ffffff',
        ink: fromLch(0.21, 0.02, hue),
        mid: fromLch(0.5, 0.022, hue),
        line: fromLch(0.905, 0.013, hue),
        fill: '',
        on: '',
        accent: ''
      }
  if (dark) {
    muted = fromLch(0.255, 0.026, hue)
    hover = fromLch(0.285, 0.032, hue)
  } else {
    muted = fromLch(0.955, 0.012, hue)
    hover = fromLch(0.935, 0.02, hue)
  }

  // A stop that already works as a surface is used exactly as the palette has it.
  if (dark && darkestLightness <= 0.27) {
    const raised = (by: number): string =>
      fromLch(darkestLightness + by, Math.min(darkestChroma, 0.075), darkestHue)
    colors.bg = darkest
    colors.side = raised(0.022)
    colors.card = raised(0.042)
    colors.line = raised(0.135)
    colors.mid = fromLch(0.79, 0.022, darkestHue)
    muted = raised(0.08)
    hover = raised(0.115)
  } else if (!dark && lightestLightness >= 0.91) {
    colors.side = lightest
    colors.bg = fromLch(0.988, Math.min(lightestChroma, 0.012), lightestHue)
    colors.mid = fromLch(0.47, 0.022, hue)
  }

  const chroma = Math.min(Math.max(leadChroma, 0.07), dark ? 0.14 : 0.17)
  let lightness = dark ? Math.max(leadLightness, 0.74) : Math.min(leadLightness, 0.5)
  let lead = fromLch(lightness, chroma, hue)
  while (
    Math.min(contrast(lead, muted), contrast(lead, hover), contrast(lead, colors.side)) < 4.55
  ) {
    lightness += dark ? 0.01 : -0.01
    lead = fromLch(lightness, chroma, hue)
  }
  colors.fill = lead
  colors.accent = lead
  colors.on = contrast(lead, '#ffffff') >= 4.5 ? '#ffffff' : '#0b0d10'
  return colors
}

function glowColors(theme: SkyTheme, dark: boolean): readonly string[] {
  if (theme.id === KAIRO.id) {
    return KAIRO_GLOW[dark ? 'dark' : 'light']
  }
  return theme.stops.map((stop) => {
    const [lightness, chroma, hue] = lchOf(stop)
    if (dark) {
      if (lightness >= 0.2 && lightness <= 0.36) {
        return stop
      }
      return fromLch(
        Math.min(0.34, Math.max(0.24, lightness)),
        Math.min(chroma, hue > 0 && hue < 1 ? 0.06 : 0.1),
        hue
      )
    }
    return lightness >= 0.86 ? stop : fromLch(0.875, Math.min(Math.max(chroma, 0.02), 0.085), hue)
  })
}

function themeById(id: string): SkyTheme {
  return SKY_THEMES.find((theme) => theme.id === id) ?? KAIRO
}

export function themeForHour(date = new Date()): SkyTheme {
  const minutes = date.getHours() * 60 + date.getMinutes()
  const hours = SKY_THEMES.filter((theme) => theme.set === 'Sky hours')
  const passed = hours.filter((theme) => {
    const [hour, minute] = theme.at.split(':').map(Number) as [number, number]
    return minutes >= hour * 60 + minute
  })
  return (passed.at(-1) ?? hours.at(-1)) as SkyTheme
}

export function paintLook(look: Look): void {
  const root = document.documentElement
  const dark =
    look.mode === 'dark' ||
    (look.mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  const theme = look.followHour ? themeForHour() : themeById(look.theme)
  const colors = surfaceColors(theme, dark)
  // Text on glass needs a little more ink than text on a solid panel.
  const painted = { ...colors, mid: mix(colors.mid, colors.ink, dark ? 0.1 : 0.3) }
  for (const [name, value] of Object.entries(painted)) {
    root.style.setProperty(`--${name}`, value)
  }

  const edges = theme.id === KAIRO.id ? KAIRO_EDGE : theme.stops
  edges.forEach((stop, index) => root.style.setProperty(`--sky-${index + 1}`, stop))
  glowColors(theme, dark).forEach((glow, index) =>
    root.style.setProperty(
      `--glow-${index + 1}`,
      look.glass === 'quiet' ? mix(colors.bg, glow, 0.45) : glow
    )
  )
  root.classList.toggle('dark', dark)
  root.dataset.glass = look.glass
}
