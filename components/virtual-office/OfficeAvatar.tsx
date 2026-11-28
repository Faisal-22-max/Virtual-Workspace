import { memo, type CSSProperties, type Ref } from 'react'
import type { OfficeDirection } from '../../lib/office-realtime'

export const OfficeAvatar = memo(function OfficeAvatar({
  name, color, x, y, direction, moving, avatarRef,
}: {
  name: string
  color: string
  x?: number
  y?: number
  direction?: OfficeDirection
  moving?: boolean
  avatarRef?: Ref<HTMLDivElement>
}) {
  const local = !!avatarRef
  return (
    <div
      ref={avatarRef}
      className={`office-avatar ${local ? 'office-avatar-local' : ''} ${moving ? 'office-avatar-moving' : ''}`}
      style={{
        ...(x !== undefined && y !== undefined && {
          left: `${x * 100}%`, top: `${y * 100}%`,
          zIndex: 10 + Math.round(y * 1000),
        }),
        '--avatar-color': color,
      } as CSSProperties}
      data-direction={direction}
    >
      <div className="office-avatar-name"><i />{name}{local ? ' · You' : ''}</div>
      <svg className="office-avatar-body" viewBox="0 0 42 56" aria-hidden="true">
        <ellipse cx="21" cy="51" rx="13" ry="4" fill="#16243a" opacity=".21" />
        {local && <ellipse cx="21" cy="50" rx="15" ry="5" fill="none" stroke="#6366f1" strokeWidth="2" />}
        <g className="office-avatar-leg office-avatar-leg-left"><path d="M15 36v12h5V36" fill="#27374d" /><rect x="13" y="47" width="8" height="4" rx="2" fill="#172438" /></g>
        <g className="office-avatar-leg office-avatar-leg-right"><path d="M22 36v12h5V36" fill="#27374d" /><rect x="22" y="47" width="8" height="4" rx="2" fill="#172438" /></g>
        <path className="office-avatar-shirt" d="M11 29q10-8 20 0l2 9-5 2-2-3v6H16v-6l-2 3-5-2z" />
        <g className="office-avatar-head">
          <rect x="10" y="8" width="22" height="21" rx="9" fill="#edbb93" />
          <path d="M10 20v-4a11 11 0 0 1 22 0v4l-3-1-2-6q-6 5-14 4l-1 4z" fill="#35283a" />
          <g className="office-avatar-front" fill="#302938"><circle cx="17" cy="20" r="1" /><circle cx="25" cy="20" r="1" /><path d="M19 24q2 2 4 0" fill="none" stroke="#a06050" /></g>
          <path className="office-avatar-back" d="M10 18q0-11 11-11t11 11v5q-10 8-22 0z" fill="#35283a" />
          <g className="office-avatar-side"><path d="M29 17q6 5 0 6" fill="#edbb93" /><circle cx="27" cy="20" r="1" fill="#302938" /></g>
        </g>
      </svg>
    </div>
  )
})
