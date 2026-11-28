import { layoutRects, type NormalizedRect } from './collision'
import type { NormalizedPosition } from './coordinates'

export type OfficeZone = NormalizedRect & { id: string; name: string; description: string; tone: string }
export type OfficeScene = { obstacles: NormalizedRect[]; zones: OfficeZone[]; preset: boolean }

const zones: OfficeZone[] = [
  { id: 'focus', name: 'Focus desks', x: .025, y: .055, width: .30, height: .38, tone: 'sage', description: 'Individual workstations for quiet, uninterrupted work.' },
  { id: 'meeting', name: 'Meeting room', x: .35, y: .055, width: .30, height: .38, tone: 'blue', description: 'A space for team discussions and presentations.' },
  { id: 'team', name: 'Team desks', x: .675, y: .055, width: .30, height: .38, tone: 'sage', description: 'Shared workstations for collaborating with your team.' },
  { id: 'lounge', name: 'Lounge', x: .025, y: .57, width: .30, height: .37, tone: 'clay', description: 'Take a break or catch up with a coworker.' },
  { id: 'reception', name: 'Reception', x: .35, y: .57, width: .30, height: .37, tone: 'sand', description: 'The entrance and welcome point for the office.' },
  { id: 'shared', name: 'Shared workspace', x: .675, y: .57, width: .30, height: .37, tone: 'blue', description: 'An open space for informal collaboration.' },
]

const presetFurniture: NormalizedRect[] = [
  { x: .05, y: .17, width: .112, height: .11, type: 'desk' },
  { x: .186, y: .17, width: .112, height: .11, type: 'desk' },
  { x: .065, y: .32, width: .10, height: .08, type: 'desk' },
  { x: .417, y: .181, width: .165, height: .145, type: 'meeting' },
  { x: .425, y: .069, width: .15, height: .031, type: 'screen' },
  { x: .348, y: .057, width: .014, height: .34, type: 'wall' },
  { x: .638, y: .057, width: .014, height: .34, type: 'wall' },
  { x: .348, y: .057, width: .304, height: .014, type: 'wall' },
  { x: .348, y: .395, width: .105, height: .014, type: 'wall' },
  { x: .547, y: .395, width: .105, height: .014, type: 'wall' },
  { x: .715, y: .164, width: .21, height: .15, type: 'team' },
  { x: .058, y: .663, width: .075, height: .205, type: 'sofa' },
  { x: .161, y: .655, width: .12, height: .078, type: 'lounge' },
  { x: .173, y: .77, width: .103, height: .084, type: 'coffee' },
  { x: .374, y: .67, width: .103, height: .085, type: 'counter' },
  { x: .704, y: .649, width: .041, height: .058, type: 'plant' },
  { x: .769, y: .694, width: .129, height: .147, type: 'shared' },
  { x: .911, y: .833, width: .041, height: .058, type: 'plant' },
  { x: .283, y: .852, width: .033, height: .056, type: 'plant' },
]

export function officeScene(config: Record<string, unknown>, size?: string, template?: string): OfficeScene {
  if (Object.keys(config).length === 0) {
    const scale = size === 'small' ? .87 : size === 'large' ? 1.05 : 1
    return {
      preset: true,
      zones: zones.map(zone => zone.id === 'meeting' && template && template !== 'default'
        ? { ...zone, name: `${template} meeting room` } : zone),
      obstacles: presetFurniture.map(rect => ['desk', 'team', 'shared'].includes(rect.type ?? '')
        ? { ...rect, width: rect.width * scale } : rect),
    }
  }

  const obstacles = layoutRects(config)
  return {
    preset: false,
    obstacles,
    // Persisted rectangles already block movement. Their walkable interaction areas
    // extend into the adjacent aisle without changing the stored collision geometry.
    zones: obstacles.flatMap((rect, index) => {
      const name = rect.label?.trim()
      if (!name || rect.type === 'wall') return []
      const padding = .055
      const x = Math.max(0, rect.x - padding)
      const y = Math.max(0, rect.y - padding)
      return [{
        id: `layout-${index}`, name, x, y, width: Math.min(1, rect.x + rect.width + padding) - x,
        height: Math.min(1, rect.y + rect.height + padding) - y,
        tone: rect.type === 'lounge' ? 'clay' : 'blue',
        description: `You are near ${name}.`,
      }]
    }),
  }
}

export function zoneAt(position: NormalizedPosition, areas: OfficeZone[]) {
  return areas.find(area => position.x >= area.x && position.x <= area.x + area.width &&
    position.y >= area.y && position.y <= area.y + area.height)
}

export function cameraFocus(value: number, zoom: number) {
  const halfView = .5 / zoom
  return Math.max(halfView, Math.min(1 - halfView, value))
}
