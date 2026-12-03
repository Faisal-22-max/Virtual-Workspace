import { useCallback, useLayoutEffect, useRef } from 'react'
import { OFFICE_MOVEMENT_INTERVAL_MS } from '../lib/office-realtime'
import { moveWithCollision, type NormalizedRect } from '../lib/office/collision'
import type { NormalizedPosition } from '../lib/office/coordinates'
import { DEFAULT_AVATAR_SPEED, directionFromVector, type OfficeDirection } from '../lib/office/movement'

const movementKeys = new Set(['arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'w', 'a', 's', 'd'])

type SendMovement = (
  event: 'player_moved' | 'player_stopped',
  position: NormalizedPosition,
  direction: OfficeDirection,
) => void

function samePosition(a: NormalizedPosition, b: NormalizedPosition) {
  return a.x === b.x && a.y === b.y
}

export function useAvatarMovement(
  officeId: string | undefined,
  obstacles: NormalizedRect[],
  sendMovement: SendMovement,
  onPosition: (position: NormalizedPosition) => void,
  speed = DEFAULT_AVATAR_SPEED,
) {
  const position = useRef<NormalizedPosition>({ x: 0.5, y: 0.78 })
  const direction = useRef<OfficeDirection>('down')
  const avatar = useRef<HTMLDivElement | null>(null)
  const options = useRef({ obstacles, sendMovement, speed, onPosition })
  const click = useRef<((target: NormalizedPosition) => void) | null>(null)

  useLayoutEffect(() => {
    options.current = { obstacles, sendMovement, speed, onPosition }
    onPosition(position.current)
  }, [obstacles, sendMovement, speed, onPosition])

  const setPosition = useCallback((next: NormalizedPosition) => {
    position.current = next
    options.current.onPosition(next)
    const element = avatar.current
    if (!element) return
    element.style.left = `${next.x * 100}%`
    element.style.top = `${next.y * 100}%`
    element.dataset.direction = direction.current
    element.style.zIndex = String(10 + Math.round(next.y * 1000))
  }, [])

  const avatarRef = useCallback((element: HTMLDivElement | null) => {
    avatar.current = element
    if (element) setPosition(position.current)
  }, [setPosition])

  useLayoutEffect(() => {
    if (!officeId) return

    const keys = new Set<string>()
    let frame: number | null = null
    let previousTime = 0
    let moving = false
    let lastSampleTime = -Infinity
    let lastSentPosition: NormalizedPosition | null = null

    const sample = (now: number) => {
      if (now - lastSampleTime < OFFICE_MOVEMENT_INTERVAL_MS) return
      if (lastSentPosition && samePosition(position.current, lastSentPosition)) return
      lastSampleTime = now
      lastSentPosition = position.current
      options.current.sendMovement('player_moved', position.current, direction.current)
    }

    const stop = () => {
      if (!moving) return
      moving = false
      avatar.current?.classList.remove('office-avatar-moving')
      lastSentPosition = position.current
      options.current.sendMovement('player_stopped', position.current, direction.current)
    }

    const move = (target: NormalizedPosition, now: number) => {
      const current = position.current
      const next = moveWithCollision(current, target, options.current.obstacles)
      if (samePosition(current, next)) return false
      direction.current = directionFromVector(next.x - current.x, next.y - current.y)
      setPosition(next)
      if (!moving) {
        moving = true
        avatar.current?.classList.add('office-avatar-moving')
      }
      sample(now)
      return true
    }

    const input = () => ({
      x: Number(keys.has('arrowright') || keys.has('d')) - Number(keys.has('arrowleft') || keys.has('a')),
      y: Number(keys.has('arrowdown') || keys.has('s')) - Number(keys.has('arrowup') || keys.has('w')),
    })

    const animate = (now: number) => {
      frame = null
      const { x, y } = input()
      const length = Math.hypot(x, y)
      if (!length) {
        stop()
        return
      }

      const delta = Math.max(now - previousTime, 0) / 1000
      previousTime = Math.max(now, previousTime)
      const distance = options.current.speed * delta / length
      const current = position.current
      if (delta > 0 && !move({ x: current.x + x * distance, y: current.y + y * distance }, now)) stop()
      frame = requestAnimationFrame(animate)
    }

    const updateLoop = () => {
      const { x, y } = input()
      if (x || y) {
        if (frame !== null) return
        previousTime = performance.now()
        frame = requestAnimationFrame(animate)
        return
      }
      if (frame !== null) cancelAnimationFrame(frame)
      frame = null
      stop()
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase()
      if (!movementKeys.has(key) || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return
      if (event.target instanceof HTMLElement &&
        (event.target.isContentEditable || event.target.closest('input, textarea, select'))) return
      event.preventDefault()
      if (event.repeat || keys.has(key)) return
      keys.add(key)
      updateLoop()
    }

    const handleKeyUp = (event: KeyboardEvent) => {
      if (keys.delete(event.key.toLowerCase())) updateLoop()
    }

    const handleBlur = () => {
      keys.clear()
      updateLoop()
    }

    const handleVisibility = () => {
      if (document.hidden) handleBlur()
    }

    click.current = (target) => {
      move(target, performance.now())
      if (frame === null) stop()
    }

    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('keyup', handleKeyUp)
    window.addEventListener('blur', handleBlur)
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      if (frame !== null) cancelAnimationFrame(frame)
      avatar.current?.classList.remove('office-avatar-moving')
      click.current = null
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('keyup', handleKeyUp)
      window.removeEventListener('blur', handleBlur)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [officeId, setPosition])

  const moveTo = useCallback((target: NormalizedPosition) => click.current?.(target), [])
  const getPosition = useCallback(() => position.current, [])
  return { avatarRef, setPosition, moveTo, getPosition }
}
