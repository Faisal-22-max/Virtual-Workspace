import { memo } from 'react'
import type { NormalizedRect } from '../../lib/office/collision'
import type { OfficeScene } from '../../lib/office/experience'

export function rectStyle(rect: NormalizedRect) {
  return { left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.width * 100}%`, height: `${rect.height * 100}%` }
}

function Furniture({ type }: { type?: string }) {
  if (type === 'plant') return <g><ellipse cx="50" cy="34" rx="35" ry="29" fill="#263f35" /><ellipse cx="38" cy="25" rx="21" ry="18" fill="#709666" /><ellipse cx="65" cy="20" rx="21" ry="17" fill="#537f58" /><ellipse cx="57" cy="41" rx="23" ry="18" fill="#83a874" /></g>
  if (type === 'lounge' || type === 'sofa') return <g><rect x="3" y="8" width="94" height="48" rx="12" fill="#9b6050" /><rect x="8" y="12" width="84" height="33" rx="9" fill="#d9937c" /><path d="M17 38V17h66v21M50 19v20" fill="none" stroke="#b97564" strokeWidth="3" /><rect x="20" y="17" width="15" height="12" rx="3" fill="#efd8a4" /></g>
  if (type === 'wall' || type === 'screen') return <g><rect width="100" height="58" rx="4" fill={type === 'wall' ? '#485b61' : '#32445a'} /><rect width="100" height="33" rx="4" fill={type === 'wall' ? '#849693' : '#9bbac4'} /></g>
  const seating = type === 'meeting' || type === 'team' || type === 'shared'
  const desk = type === 'desk' || type === 'team'
  return (
    <g>
      {seating && [18, 50, 82].map(x => <g key={x} fill="#617f86"><rect x={x - 9} y="1" width="18" height="13" rx="4" /><rect x={x - 9} y="46" width="18" height="13" rx="4" /></g>)}
      {type === 'desk' && <rect x="40" y="41" width="20" height="17" rx="5" fill="#4e6875" />}
      <rect x="4" y={seating ? 12 : 6} width="92" height={seating ? 36 : 39} rx={type === 'coffee' ? 19 : 8} fill="#855f46" />
      <rect x="4" y={seating ? 10 : 4} width="92" height={seating ? 31 : 35} rx={type === 'coffee' ? 17 : 7} fill={type === 'counter' ? '#a28d70' : '#deb894'} />
      {desk ? <>
        <rect x="22" y="9" width="35" height="16" rx="3" fill="#334759" /><rect x="25" y="11" width="29" height="11" rx="2" fill="#8fb3ba" />
        <rect x="28" y="28" width="25" height="3" rx="1" fill="#f4e6d0" /><rect x="67" y="11" width="12" height="14" rx="2" fill="#f6e6cc" /><circle cx="84" cy="28" r="4" fill="#6b8a62" />
      </> : <><rect x="36" y="18" width="23" height="13" rx="2" fill="#f3e5c7" /><circle cx="68" cy="22" r="5" fill="#779681" /><circle cx="26" cy="28" r="4" fill="#f2f1e5" /></>}
      {type === 'counter' && <text x="50" y="55" textAnchor="middle" fill="#3a4445" fontSize="8" fontWeight="800" letterSpacing="1.7">WELCOME</text>}
    </g>
  )
}

export const OfficeFloor = memo(function OfficeFloor({ scene }: { scene: OfficeScene }) {
  return (
    <div className="office-floor-art" aria-hidden="true">
      {scene.zones.map(zone => (
        <div key={zone.id} data-zone-floor={zone.id} className={`office-zone-floor office-zone-${zone.tone}`} style={rectStyle(zone)}>
          <span>{zone.name}</span>
        </div>
      ))}
      {scene.preset && <><div className="office-aisle" /><div className="office-entrance" /></>}
    </div>
  )
})

export const OfficeFurniture = memo(function OfficeFurniture({ obstacles }: { obstacles: NormalizedRect[] }) {
  return obstacles.map((rect, index) => (
    <div className="office-fixture" key={index} aria-hidden="true"
      style={{ ...rectStyle(rect), zIndex: 10 + Math.round((rect.y + rect.height) * 1000) }}>
      <svg viewBox="0 0 100 60" preserveAspectRatio="none"><Furniture type={rect.type} /></svg>
    </div>
  ))
})
