import { useEffect, useRef, type ReactNode } from 'react'
import { Glyph, type Tone } from './console-icons.js'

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
    words.length > 1 ? words.slice(0, most).map((word) => word.charAt(0)) : [(words[0] ?? '').slice(0, most)]
  return letters.join('').toUpperCase()
}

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

const DOTS = 260
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))

type Draw = (context: CanvasRenderingContext2D, size: number, time: number) => void

/** Work: a ball of dots, evenly spread, that turns. */
const drawBall: Draw = (context, size, time) => {
  const radius = size * 0.43
  const dots = Math.round(DOTS * Math.min(1, size / 52))
  for (let index = 0; index < dots; index += 1) {
    const y = 1 - (2 * (index + 0.5)) / dots
    const ring = Math.sqrt(1 - y * y)
    const angle = index * GOLDEN_ANGLE + time / 2600
    const depth = (Math.sin(angle) * ring + 1) / 2
    context.globalAlpha = 0.12 + depth * 0.88
    context.beginPath()
    context.arc(size / 2 + Math.cos(angle) * ring * radius, size / 2 + y * radius, 0.4 + depth * (size / 60), 0, 7)
    context.fill()
  }
}

/** Anything else: a still ring, a little out of round, its line made of fine strands. */
const drawRing: Draw = (context, size) => {
  const strands = size > 30 ? 5 : 2
  context.lineWidth = Math.max(0.8, size / 48)
  for (let strand = 0; strand < strands; strand += 1) {
    const reach = size * (0.33 + strand * (size > 30 ? 0.013 : 0.03))
    context.globalAlpha = 0.34 + strand * 0.06
    context.beginPath()
    for (let step = 0; step <= 90; step += 1) {
      const angle = (step / 90) * Math.PI * 2
      const radius = reach * (1 + 0.07 * Math.sin(3 * angle + 0.5 + strand * 0.09) + 0.03 * Math.sin(5 * angle + 1.2))
      context.lineTo(size / 2 + Math.cos(angle) * radius, size / 2 + Math.sin(angle) * radius)
    }
    context.stroke()
  }
}

// It moves only while its bot works, so movement always means work.
export function Orb({ tone, size }: { tone: Tone; size: number }): ReactNode {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const context = canvas.current?.getContext('2d')
    if (!canvas.current || !context) {
      return
    }
    const scale = window.devicePixelRatio || 1
    canvas.current.width = size * scale
    canvas.current.height = size * scale
    const paint = tone === 'working' ? drawBall : drawRing
    const draw = (time: number): void => {
      // Read at each turn, since a change of theme repaints nothing else here.
      const ink = canvas.current === null ? '' : getComputedStyle(canvas.current).color
      context.setTransform(scale, 0, 0, scale, 0, 0)
      context.clearRect(0, 0, size, size)
      context.fillStyle = ink
      context.strokeStyle = ink
      paint(context, size, time)
    }
    const isStill = tone !== 'working' || window.matchMedia('(prefers-reduced-motion: reduce)').matches
    let frame = 0
    const turn = (time: number): void => {
      draw(time)
      frame = window.requestAnimationFrame(turn)
    }
    if (isStill) {
      draw(0)
      const repaint = new MutationObserver(() => draw(0))
      repaint.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['class', 'style']
      })
      return () => repaint.disconnect()
    }
    frame = window.requestAnimationFrame(turn)
    return () => window.cancelAnimationFrame(frame)
  }, [size, tone])
  return (
    <span className={`orb ${tone}`} aria-hidden="true">
      <canvas ref={canvas} style={{ width: size, height: size }} />
    </span>
  )
}
