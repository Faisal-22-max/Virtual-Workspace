export const DEFAULT_AVATAR_SPEED = 0.30

export type OfficeDirection = 'up' | 'down' | 'left' | 'right'

export function directionFromVector(dx: number, dy: number): OfficeDirection {
  if (Math.abs(dx) > Math.abs(dy)) return dx < 0 ? 'left' : 'right'
  return dy < 0 ? 'up' : 'down'
}
