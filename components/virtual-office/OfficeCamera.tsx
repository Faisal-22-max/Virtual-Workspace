import { useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { normalizePointer, type NormalizedPosition } from '../../lib/office/coordinates'
import { cameraFocus, type OfficeZone } from '../../lib/office/experience'
import { rectStyle } from './OfficeFloor'

const MIN_ZOOM = 1
const MAX_ZOOM = 2
const CENTER = { x: .5, y: .5 }

export function OfficeCamera({ children, moveTo, getPosition, zone, membersVisible, toggleMembers }: {
  children: ReactNode
  moveTo: (position: NormalizedPosition) => void
  getPosition: () => NormalizedPosition
  zone?: OfficeZone
  membersVisible: boolean
  toggleMembers: () => void
}) {
  const [zoom, setZoom] = useState(MIN_ZOOM)
  const [focus, setFocus] = useState(CENTER)
  const [dragging, setDragging] = useState(false)
  const world = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number; x: number; y: number; focus: NormalizedPosition; moved: boolean } | null>(null)
  const view = { x: cameraFocus(focus.x, zoom), y: cameraFocus(focus.y, zoom) }

  function adjustZoom(delta: number) {
    setFocus(view)
    setZoom(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom + delta)))
  }

  function centerAvatar() {
    setFocus(getPosition())
    if (zoom === MIN_ZOOM) setZoom(1.25)
  }

  function startPointer(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary) return
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, focus: view, moved: false }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function pan(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current
    if (!start || event.pointerId !== start.id || !world.current) return
    const dx = event.clientX - start.x
    const dy = event.clientY - start.y
    if (!start.moved && Math.hypot(dx, dy) < 6) return
    start.moved = true
    if (zoom === MIN_ZOOM) return
    setDragging(true)
    const bounds = world.current.getBoundingClientRect()
    setFocus({ x: cameraFocus(start.focus.x - dx / bounds.width, zoom), y: cameraFocus(start.focus.y - dy / bounds.height, zoom) })
  }

  function endPointer(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current
    if (!start || start.id !== event.pointerId) return
    drag.current = null
    setDragging(false)
    if (event.type === 'pointerup' && !start.moved && world.current) {
      moveTo(normalizePointer(event.clientX, event.clientY, world.current.getBoundingClientRect()))
    }
  }

  return (
    <section className="office-stage" aria-label="Office navigation">
      <div className="office-toolbar">
        <div className="office-toolbar-controls">
          <button type="button" aria-label="Zoom out" disabled={zoom === MIN_ZOOM} onClick={() => adjustZoom(-.25)}>−</button>
          <output aria-label="Zoom level">{Math.round(zoom * 100)}%</output>
          <button type="button" aria-label="Zoom in" disabled={zoom === MAX_ZOOM} onClick={() => adjustZoom(.25)}>+</button>
          <button type="button" onClick={centerAvatar}>Center on me</button>
        </div>
        <button type="button" aria-pressed={membersVisible} onClick={toggleMembers}>Members</button>
      </div>
      <div className={`office-map ${dragging ? 'office-map-dragging' : ''}`} aria-label="Virtual office map"
        onPointerDown={startPointer} onPointerMove={pan} onPointerUp={endPointer}
        onPointerCancel={endPointer} onLostPointerCapture={endPointer}>
        <div ref={world} className="office-world" style={{
          transform: `translate(${(0.5 - view.x * zoom) * 100}%, ${(0.5 - view.y * zoom) * 100}%) scale(${zoom})`,
        }}>
          {children}
          {zone && <div className="office-zone-highlight" data-zone={zone.id} style={rectStyle(zone)} />}
        </div>
      </div>
      <div className="office-map-caption">
        <span><kbd>WASD</kbd> or <kbd>↑ ↓ ← →</kbd> to move · Click to move · Drag to pan when zoomed</span>
        {zone && <span><kbd>E</kbd> Area details</span>}
      </div>
    </section>
  )
}
