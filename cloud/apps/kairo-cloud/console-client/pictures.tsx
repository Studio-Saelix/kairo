import { useEffect, useRef, type ReactNode } from 'react'
import { Glyph, type Tone } from './console-icons.js'
import { paintOrb, type Ink, type OrbShape, type OrbSize } from './orb-shapes.js'

export function Monogram({ name, tone }: { name: string; tone?: Tone }): ReactNode {
  return (
    <span className="monogram" aria-hidden="true">
      {initials(name, 2).replace(/.$/, (last) => last.toLowerCase())}
      {tone !== undefined && <Glyph tone={tone} size={12} />}
    </span>
  )
}

/** Letters that stand for a name: of its first words, or of its one word. */
function initials(name: string, most: number): string {
  const words = name.split(/[\s@._-]+|\b(?:of|the|and|for)\b/i).filter(Boolean)
  const letters =
    words.length > 1
      ? words.slice(0, most).map((word) => word.charAt(0))
      : [(words[0] ?? '').slice(0, most)]
  return letters.join('').toUpperCase()
}

const SHOWN_SIZE = { 64: 52, 20: 20 } as const

export function Face({
  name,
  size,
  isYou = false,
  isHere = false
}: {
  name: string
  size: number
  isYou?: boolean
  isHere?: boolean
}): ReactNode {
  return (
    <span
      className={['face', isYou && 'is-you', isHere && 'on'].filter(Boolean).join(' ')}
      style={{ width: size, height: size, fontSize: size * 0.44 }}
      aria-hidden="true"
    >
      {initials(name, 1)}
    </span>
  )
}

/** An element's color in numbers, whatever way the theme writes it. */
function inkOf(element: Element): Ink {
  const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  if (!context) {
    return [0, 0, 0]
  }
  context.fillStyle = getComputedStyle(element).color
  context.fillRect(0, 0, 1, 1)
  const [red = 0, green = 0, blue = 0] = context.getImageData(0, 0, 1, 1).data
  return [red, green, blue]
}

/** What a bot is up to, as a shape. It moves only while its bot works, so movement always means work. */
export function Orb({
  tone,
  size,
  shape = 'working'
}: {
  tone: Tone
  size: OrbSize
  shape?: OrbShape
}): ReactNode {
  const canvas = useRef<HTMLCanvasElement>(null)
  const shown = tone === 'working' ? shape : 'still'
  useEffect(() => {
    const context = canvas.current?.getContext('2d')
    if (!context) {
      return
    }
    const scale = Math.min(2, window.devicePixelRatio || 1)
    context.canvas.width = size * scale
    context.canvas.height = size * scale
    const page = document.documentElement
    let look = { ink: inkOf(context.canvas), isDark: page.classList.contains('dark') }
    const draw = (time: number): void => {
      context.setTransform(scale, 0, 0, scale, 0, 0)
      paintOrb(context, { shape: shown, size, seconds: time / 1000, ...look })
    }
    draw(performance.now())
    const repaint = new MutationObserver(() => {
      look = { ink: inkOf(context.canvas), isDark: page.classList.contains('dark') }
      draw(performance.now())
    })
    repaint.observe(page, { attributes: true, attributeFilter: ['class', 'style'] })
    let frame = 0
    const turn = (time: number): void => {
      draw(time)
      frame = window.requestAnimationFrame(turn)
    }
    if (shown !== 'still' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      frame = window.requestAnimationFrame(turn)
    }
    return () => {
      window.cancelAnimationFrame(frame)
      repaint.disconnect()
    }
  }, [size, shown, tone])
  return (
    <span className={`orb ${tone}`} aria-hidden="true">
      <canvas ref={canvas} style={{ width: SHOWN_SIZE[size], height: SHOWN_SIZE[size] }} />
    </span>
  )
}
