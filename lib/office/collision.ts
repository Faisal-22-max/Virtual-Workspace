import { clamp01, type NormalizedPosition } from './coordinates'

export type NormalizedRect = {
  x: number
  y: number
  width: number
  height: number
  type?: string
  label?: string
}

export function getLayoutRect(
  rect: Record<string, unknown>,
): NormalizedRect | null {
  const x = rect.x
  const y = rect.y
  const width = rect.width
  const height = rect.height
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof width !== 'number' ||
    typeof height !== 'number'
  ) return null

  return {
    x: clamp01(x),
    y: clamp01(y),
    width: clamp01(width),
    height: clamp01(height),
    type: typeof rect.type === 'string' ? rect.type : undefined,
    label: typeof rect.label === 'string' ? rect.label : undefined,
  }
}

export function layoutRects(mapConfig: unknown): NormalizedRect[] {
  if (!mapConfig || typeof mapConfig !== 'object') return []
  const config = mapConfig as Record<string, unknown>
  const candidates = [
    config.obstacles,
    config.rooms,
    config.spaces,
    config.objects,
  ]

  return candidates.flatMap((value) => {
    if (!Array.isArray(value)) return []
    return value
      .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
      .map(getLayoutRect)
      .filter((item): item is NormalizedRect => item !== null)
  })
}

const AVATAR_RADIUS = 0.018

export function pointIsBlocked(
  point: NormalizedPosition,
  obstacles: NormalizedRect[],
  avatarRadius = AVATAR_RADIUS,
): boolean {
  return obstacles.some((rect) =>
    point.x + avatarRadius > rect.x &&
    point.x - avatarRadius < rect.x + rect.width &&
    point.y + avatarRadius > rect.y &&
    point.y - avatarRadius < rect.y + rect.height,
  )
}

function axisTimes(origin: number, delta: number, min: number, max: number) {
  if (delta === 0) {
    return origin > min && origin < max ? [-Infinity, Infinity] : [Infinity, -Infinity]
  }
  return delta > 0
    ? [(min - origin) / delta, (max - origin) / delta]
    : [(max - origin) / delta, (min - origin) / delta]
}

export function moveWithCollision(
  current: NormalizedPosition,
  next: NormalizedPosition,
  obstacles: NormalizedRect[],
): NormalizedPosition {
  let position = current
  let target = { x: clamp01(next.x), y: clamp01(next.y) }

  // Two contacts can block both axes. A third sweep applies any remaining motion.
  for (let pass = 0; pass < 3; pass++) {
    const dx = target.x - position.x
    const dy = target.y - position.y
    if (dx === 0 && dy === 0) return position

    let contact: { time: number; axis: 'x' | 'y'; edge: number } | undefined
    for (const rect of obstacles) {
      const left = rect.x - AVATAR_RADIUS
      const right = rect.x + rect.width + AVATAR_RADIUS
      const top = rect.y - AVATAR_RADIUS
      const bottom = rect.y + rect.height + AVATAR_RADIUS
      const [enterX, exitX] = axisTimes(position.x, dx, left, right)
      const [enterY, exitY] = axisTimes(position.y, dy, top, bottom)
      const entry = Math.max(enterX, enterY)

      // An avatar already inside an obstacle can leave after a spawn or layout update.
      if (entry < 0 || entry >= Math.min(exitX, exitY, contact?.time ?? 1)) continue
      contact = enterX >= enterY
        ? { time: entry, axis: 'x', edge: dx > 0 ? left : right }
        : { time: entry, axis: 'y', edge: dy > 0 ? top : bottom }
    }

    if (!contact) return target
    position = {
      x: position.x + dx * contact.time,
      y: position.y + dy * contact.time,
      [contact.axis]: contact.edge,
    }
    target = { ...target, [contact.axis]: contact.edge }
  }
  return position
}
