/*!
 * The shapes of thinking-orbs (https://libraries.dev/orbs), only the five used here.
 *
 * MIT License
 *
 * Copyright (c) 2026 Jakub Antalik
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

/** `white` is how far a dot fades into the page, 0 to 1. */
type Dot = Readonly<{ x: number; y: number; z: number; r: number; white: number; alpha: number }>
type Point = readonly [x: number, y: number, z: number]
type Frame = (size: number, time: number) => Dot[]

export type OrbShape = 'working' | 'searching' | 'solving' | 'composing' | 'still'
export type OrbSize = 64 | 20
export type Ink = readonly [red: number, green: number, blue: number]

const TURN = 2 * Math.PI

const hash = (a: number, b: number): number => {
  const h = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453
  return h - Math.floor(h)
}

/** How points in space land on the picture, for a ball turned by `yaw` and tipped by `tilt`. */
function camera(yaw: number, tilt: number, size: number, scale = 1): (point: Point) => Point {
  const [sinTilt, cosTilt, sinYaw, cosYaw] = [
    Math.sin(tilt),
    Math.cos(tilt),
    Math.sin(yaw),
    Math.cos(yaw)
  ]
  return ([x, y, z]) => {
    const turned = -x * sinYaw + z * cosYaw
    return [
      size / 2 + (x * cosYaw + z * sinYaw) * scale,
      size / 2 - (y * cosTilt - turned * sinTilt) * scale,
      y * sinTilt + turned * cosTilt
    ]
  }
}

const dotScale = (size: number): number => (size / 300) ** 0.6

/** Points spread over a ball along its rings, each with its angle along the ring. */
function ringPoints(rings: number, density: number): { point: Point; angle: number }[] {
  return Array.from({ length: rings + 1 }, (_, ring) => {
    const latitude = -Math.PI / 2 + (ring / rings) * Math.PI
    const many = Math.max(1, Math.round(Math.abs(Math.cos(latitude)) * density))
    return Array.from({ length: many }, (_, index) => {
      const angle = (index / many) * TURN
      const point: Point = [
        Math.cos(latitude) * Math.cos(angle),
        Math.sin(latitude),
        Math.cos(latitude) * Math.sin(angle)
      ]
      return { point, angle }
    })
  }).flat()
}

/** Particles on tilted orbits. */
const orbits =
  (o: { orbits: number; path: number; pathR: number; r: number; rDepth: number }): Frame =>
  (size, time) => {
    const place = camera(time * 0.12, 0.3, size)
    const scale = dotScale(size)
    return Array.from({ length: o.orbits }, (_, orbit) => {
      const [h1, h2, h3] = [hash(orbit, 1.7), hash(orbit, 5.2), hash(orbit, 8.9)]
      const radius = (size / 2) * 0.82 * (0.45 + 0.52 * h1)
      const phi = Math.acos(2 * h2 - 1)
      const [nx, ny, nz] = [
        Math.sin(phi) * Math.cos(h1 * TURN),
        Math.cos(phi),
        Math.sin(phi) * Math.sin(h1 * TURN)
      ]
      const length = Math.max(1e-6, Math.hypot(nx, ny))
      const [ux, uy] = [-ny / length, nx / length]
      const [vx, vy, vz] = [-nz * uy, nz * ux, nx * uy - ny * ux]
      const at = (angle: number): Point => {
        const [cos, sin] = [Math.cos(angle) * radius, Math.sin(angle) * radius]
        return place([ux * cos + vx * sin, uy * cos + vy * sin, vz * sin])
      }
      const path = Array.from({ length: o.path }, (_, index): Dot => {
        const [x, y, z] = at((index / o.path) * TURN)
        return {
          x,
          y,
          z,
          r: o.pathR * scale,
          white: 0.72,
          alpha: 0.5 * (0.4 + 0.3 * (z / radius + 1))
        }
      })
      const speed = (0.25 + 0.55 * h3) * (h3 > 0.5 ? 1 : -1)
      const particles = Array.from({ length: 3 }, (_, index): Dot => {
        const [x, y, z] = at(time * speed + (index / 3) * TURN + h2 * 6)
        const depth = (z / radius + 1) / 2
        return { x, y, z, r: (o.r + o.rDepth * depth) * scale, white: 0.3 - 0.22 * depth, alpha: 1 }
      })
      return [...path, ...particles]
    }).flat()
  }

/** A globe that a line of light runs around. */
const globe = (o: {
  rings: number
  density: number
  r: number
  rDepth: number
  scan: number
}): Frame => {
  const points = ringPoints(o.rings, o.density)
  return (size, time) => {
    const place = camera(time * 0.5, 0.4 + 0.06 * Math.sin(time * 0.35), size, (size / 2) * 0.82)
    const light = time * (0.5 + 1.2 * o.scan)
    return points.map(({ point, angle }) => {
      const [x, y, z] = place(point)
      const depth = (z + 1) / 2
      const away = angle + time * 0.5 - light
      const lit =
        Math.exp(-(Math.atan2(Math.sin(away), Math.cos(away)) ** 2) / 0.18) * Math.max(0, z)
      return {
        x,
        y,
        z,
        r: (o.r + o.rDepth * depth + lit) * dotScale(size),
        white: 0.62 - 0.54 * depth,
        alpha: 0.45 + 0.55 * Math.min(1, lit)
      }
    })
  }
}

const MOVES = Array.from({ length: 14 }, (_, index) => ({
  axis: Math.min(2, Math.floor(hash(index, 2.3) * 3)),
  from: -1 + 0.5 * Math.min(3, Math.floor(hash(index, 5.9) * 4)),
  angle: ((hash(index, 7.7) < 0.5 ? 1 : -1) * Math.PI) / 2
}))
const MOVE_SECONDS = 0.42

/** How far each move is made: one after the other, then all undone, then a rest. */
function movesAt(time: number): { made: readonly number[]; active: number } {
  const many = MOVES.length
  const within = time % (2 * many * MOVE_SECONDS + 1.2)
  const slot = Math.floor(within / MOVE_SECONDS)
  if (slot >= 2 * many) {
    return { made: MOVES.map(() => 0), active: -1 }
  }
  const eased = 1 - (1 - Math.min(1, (within / MOVE_SECONDS - slot) / 0.7)) ** 3
  const active = slot < many ? slot : 2 * many - 1 - slot
  const part = slot < many ? eased : 1 - eased
  return {
    made: MOVES.map((_, index) => (index < active ? 1 : index === active ? part : 0)),
    active
  }
}

/** A ball whose slices turn like a puzzle, solved and mixed again. */
const puzzle = (o: {
  rings: number
  density: number
  r: number
  rDepth: number
  rActive: number
}): Frame => {
  const points = ringPoints(o.rings, o.density)
  return (size, time) => {
    const place = camera(time * 0.55, 0.35 + 0.1 * Math.sin(time * 0.9), size, (size / 2) * 0.82)
    const { made, active } = movesAt(time)
    return points.map(({ point }) => {
      let [px, py, pz] = point
      let isActive = false
      MOVES.forEach(({ axis, from, angle }, index) => {
        const along = axis === 0 ? px : axis === 1 ? py : pz
        const part = made[index] ?? 0
        if (part <= 0 || along < from || along >= from + 0.5) {
          return
        }
        isActive ||= index === active
        const [cos, sin] = [Math.cos(angle * part), Math.sin(angle * part)]
        if (axis === 0) {
          ;[py, pz] = [py * cos - pz * sin, py * sin + pz * cos]
        } else if (axis === 1) {
          ;[px, pz] = [px * cos + pz * sin, -px * sin + pz * cos]
        } else {
          ;[px, py] = [px * cos - py * sin, px * sin + py * cos]
        }
      })
      const [x, y, z] = place([px, py, pz])
      const depth = (z + 1) / 2
      return {
        x,
        y,
        z,
        r: (o.r + o.rDepth * depth + (isActive ? o.rActive : 0)) * dotScale(size),
        white: 0.62 - 0.54 * depth - (isActive ? 0.14 : 0),
        alpha: 1
      }
    })
  }
}

const CAMERA_TILT = 0.3

/** A waving band around a faint ball or, seen from the front, a ring a little out of round. */
const band =
  (o: {
    lanes: number
    along: number
    ball: number
    isRing: boolean
    r: number
    rDepth: number
    wave: number
  }): Frame =>
  (size, time) => {
    const radius = (size / 2) * 0.78
    const place = camera(0, CAMERA_TILT, size)
    const scale = dotScale(size)
    const ball = Array.from({ length: o.ball }, (_, index): Dot => {
      const height = 1 - (2 * (index + 0.5)) / o.ball
      const angle = index * Math.PI * (3 - Math.sqrt(5))
      const wide = Math.sqrt(1 - height * height) * radius
      const [x, y, z] = place([Math.cos(angle) * wide, height * radius, Math.sin(angle) * wide])
      return { x, y, z, r: 0.8 * scale, white: 0.78, alpha: 0.1 + 0.11 * (z / radius + 1) }
    })
    const tilt = o.isRing ? -CAMERA_TILT : 0.55
    const [up, front] = [Math.cos(tilt), Math.sin(tilt)]
    const reach = o.isRing ? radius / (1 + 0.85 * 0.23 * o.wave) : radius
    const middle = (o.lanes - 1) / 2
    const lanes = Array.from({ length: o.lanes }, (_, lane) =>
      Array.from({ length: o.along }, (_, index): Dot => {
        const angle = (index / o.along) * TURN
        const wave =
          (0.16 * Math.sin(angle * 3 - time * 1.7 + lane * 0.22) +
            0.07 * Math.sin(angle * 5 + time * 1.1)) *
          o.wave
        const off = (lane - middle) * 0.075 + (o.isRing ? 0 : wave)
        const point: Point = [
          Math.cos(angle),
          up * Math.sin(angle) - front * off,
          front * Math.sin(angle) + up * off
        ]
        const length = Math.hypot(...point) / (reach * (o.isRing ? 1 + wave : 1))
        const [x, y, z] = place([point[0] / length, point[1] / length, point[2] / length])
        const depth = (z / radius + 1) / 2
        const edge = Math.abs(lane - middle) / Math.max(1, middle)
        return {
          x,
          y,
          z,
          r: (o.r + o.rDepth * depth) * (1 - 0.25 * edge) * scale,
          white: 0.52 - 0.44 * depth + 0.18 * edge,
          alpha: 0.4 + 0.6 * depth
        }
      })
    )
    return [...ball, ...lanes.flat()]
  }

/** Each shape at both sizes, with how fast its time runs. */
const SHAPES: Readonly<
  Record<OrbShape, Readonly<Record<OrbSize, { speed: number; frame: Frame }>>>
> = {
  working: {
    64: {
      speed: 1.885,
      frame: orbits({ orbits: 12, path: 40, pathR: 1.305, r: 1.74, rDepth: 2.32 })
    },
    20: { speed: 3.9, frame: orbits({ orbits: 3, path: 10, pathR: 2.7, r: 3.6, rDepth: 4.8 }) }
  },
  searching: {
    64: { speed: 2.015, frame: globe({ rings: 11, density: 29, r: 1, rDepth: 2.835, scan: 4.08 }) },
    20: {
      speed: 2.665,
      frame: globe({ rings: 6, density: 14, r: 1.3125, rDepth: 3.719, scan: 4.335 })
    }
  },
  solving: {
    64: {
      speed: 1.82,
      frame: puzzle({ rings: 9, density: 24, r: 0.9135, rDepth: 2.588, rActive: 0.457 })
    },
    20: {
      speed: 1.95,
      frame: puzzle({ rings: 4, density: 12, r: 1.425, rDepth: 4.0375, rActive: 0.7125 })
    }
  },
  composing: {
    64: {
      speed: 2.34,
      frame: band({
        lanes: 12,
        along: 44,
        ball: 38,
        isRing: false,
        r: 1.356,
        rDepth: 2.095,
        wave: 1
      })
    },
    20: {
      speed: 3.12,
      frame: band({ lanes: 10, along: 20, ball: 8, isRing: false, r: 1.475, rDepth: 2.28, wave: 1 })
    }
  },
  still: {
    64: {
      speed: 0,
      frame: band({
        lanes: 11,
        along: 50,
        ball: 0,
        isRing: true,
        r: 1.998,
        rDepth: 3.088,
        wave: 0.368
      })
    },
    20: {
      speed: 0,
      frame: band({
        lanes: 8,
        along: 17,
        ball: 0,
        isRing: true,
        r: 2.23,
        rDepth: 3.447,
        wave: 0.565
      })
    }
  }
}
const SMALLEST_DOT = 0.3

export function paintOrb(
  context: CanvasRenderingContext2D,
  {
    shape,
    size,
    seconds,
    ink,
    isDark
  }: { shape: OrbShape; size: OrbSize; seconds: number; ink: Ink; isDark: boolean }
): void {
  const { speed, frame } = SHAPES[shape][size]
  context.clearRect(0, 0, size, size)
  for (const dot of frame(size, seconds * speed).toSorted((a, b) => a.z - b.z)) {
    const white = Math.min(1, Math.max(0, dot.white))
    const [red, green, blue] = ink.map((part) =>
      Math.round(isDark ? part * (1 - white) : part + (255 - part) * white)
    )
    context.fillStyle = `rgba(${red},${green},${blue},${dot.alpha})`
    context.beginPath()
    context.arc(dot.x, dot.y, Math.max(SMALLEST_DOT, dot.r), 0, TURN)
    context.fill()
  }
}
