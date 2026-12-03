export type NormalizedPosition = { x: number; y: number }

export function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}

export function normalizePointer(
  clientX: number,
  clientY: number,
  rect: DOMRect,
): NormalizedPosition {
  return {
    x: clamp01((clientX - rect.left) / rect.width),
    y: clamp01((clientY - rect.top) / rect.height),
  }
}
