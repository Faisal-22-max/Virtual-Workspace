'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../../app/lib/supabase'
import { useOfficeRealtime } from '../../hooks/useOfficeRealtime'
import { layoutRects, type NormalizedRect } from '../../lib/office/collision'
import { normalizePointer, clamp01, type NormalizedPosition } from '../../lib/office/coordinates'
import { useAvatarMovement } from '../../hooks/useAvatarMovement'
import type { OfficeDirection } from '../../lib/office-realtime'

type Workspace = {
  id: string
  name: string
  slug: string
  office_size?: string
  office_template?: string
}

type Office = {
  id: string
  workspace_id: string
  map_config: Record<string, unknown>
  map_version: number
  updated_at: string
}

type RosterEntry = { userId: string; name: string; color: string }
type OfficeLoadState = {
  workspaceId: string
  status: 'loading' | 'ready' | 'missing' | 'error'
  message?: string
}

const profileColor = (name: string) => {
  let hash = 0
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return `hsl(${hash % 360} 72% 58%)`
}

function withTimeout<T>(request: PromiseLike<T>, label: string): Promise<T> {
  let timeout: ReturnType<typeof setTimeout>
  const timedRequest = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => reject(new Error(`${label} timed out after 15 seconds. Check your connection and retry.`)), 15_000)
  })

  return Promise.race([Promise.resolve(request), timedRequest])
    .finally(() => clearTimeout(timeout))
}

function fallbackLayout(size = 'medium', template = 'default'): NormalizedRect[] {
  const scale = size === 'small' ? 0.88 : size === 'large' ? 1.08 : 1
  return [
    { x: 0.06, y: 0.12, width: 0.23 * scale, height: 0.16, type: 'desk', label: 'Focus desks' },
    { x: 0.71, y: 0.12, width: 0.23 * scale, height: 0.16, type: 'desk', label: 'Team desks' },
    { x: 0.39, y: 0.12, width: 0.22, height: 0.13, type: 'meeting', label: template === 'default' ? 'Meeting area' : `${template} room` },
    { x: 0.08, y: 0.68, width: 0.24, height: 0.13, type: 'lounge', label: 'Lounge' },
    { x: 0.68, y: 0.68, width: 0.24, height: 0.13, type: 'lounge', label: 'Shared space' },
  ]
}

function Avatar({
  name,
  color,
  position,
  direction,
  moving,
  local = false,
  avatarRef,
}: {
  name: string
  color: string
  position?: NormalizedPosition
  direction?: OfficeDirection
  moving?: boolean
  avatarRef?: React.Ref<HTMLDivElement>
  local?: boolean
}) {
  return (
    <div
      ref={avatarRef}
      className={`office-avatar ${local ? 'office-avatar-local' : ''} ${moving ? 'office-avatar-moving' : ''}`}
      style={{
        ...(position && { left: `${position.x * 100}%`, top: `${position.y * 100}%` }),
        '--avatar-color': color,
      } as React.CSSProperties}
      data-direction={direction}
    >
      <div className="office-avatar-name">{name}{local ? ' (you)' : ''}</div>
      <div className="office-avatar-body">
        <span className="office-avatar-face" />
      </div>
    </div>
  )
}

export default function VirtualOffice() {
  const [loading, setLoading] = useState(true)
  const [authError, setAuthError] = useState('')
  const [session, setSession] = useState<Awaited<ReturnType<typeof supabase.auth.getSession>>['data']['session'] | null>(null)
  const [profile, setProfile] = useState<{ id: string; display_name: string | null; name: string | null } | null>(null)
  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [workspaceId, setWorkspaceId] = useState('')
  const [office, setOffice] = useState<Office | null>(null)
  const [officeLoad, setOfficeLoad] = useState<OfficeLoadState>({
    workspaceId: '',
    status: 'loading',
  })
  const [officeRetry, setOfficeRetry] = useState(0)
  const [workspaceError, setWorkspaceError] = useState('')
  const [workspaceRetrying, setWorkspaceRetrying] = useState(false)
  const [rosterError, setRosterError] = useState('')
  const [roster, setRoster] = useState<RosterEntry[]>([])
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [loginBusy, setLoginBusy] = useState(false)
  const [sessionId] = useState(() =>
    typeof crypto !== 'undefined' ? crypto.randomUUID() : '',
  )
  const mapRef = useRef<HTMLDivElement>(null)
  const officeFetchIdRef = useRef('')

  const selectedWorkspace = workspaces.find((workspace) => workspace.id === workspaceId) ?? null
  const obstacles = useMemo(() => {
    if (!office) return []
    if (Object.keys(office.map_config).length > 0) return layoutRects(office.map_config)
    return fallbackLayout(selectedWorkspace?.office_size, selectedWorkspace?.office_template)
  }, [office, selectedWorkspace])

  const officeId = office?.id
  const realtimeContext = useMemo(() => {
    if (!workspaceId || !officeId || !profile || !sessionId) return null
    return {
      workspaceId,
      officeId,
      userId: profile.id,
      sessionId,
      roster,
    }
  }, [workspaceId, officeId, profile, sessionId, roster])

  const { status: realtimeStatus, remoteAvatars, sendMovement } =
    useOfficeRealtime(realtimeContext)

  const { avatarRef, setPosition, moveTo } = useAvatarMovement(officeId, obstacles, sendMovement)

  const loadWorkspaceContext = useCallback(async (profileId: string, preferredWorkspaceId = '') => {
    setWorkspaceError('')
    try {
      const { data: membershipData, error: membershipError } = await withTimeout(supabase
        .from('workspace_members')
        .select('workspace_id, role, status, workspaces(id, name, slug, office_size, office_template)')
        .eq('user_id', profileId)
        .eq('status', 'active'), 'Workspace membership lookup')

      if (membershipError) throw new Error(membershipError.message)

      const nextWorkspaces = (membershipData ?? [])
        .map((row) => {
          const workspace = Array.isArray(row.workspaces) ? row.workspaces[0] : row.workspaces
          return workspace as Workspace | null
        })
        .filter((workspace): workspace is Workspace => !!workspace)

      if ((membershipData?.length ?? 0) > 0 && nextWorkspaces.length === 0) {
        setWorkspaces([])
        setWorkspaceId('')
        setOffice(null)
        setWorkspaceError(
          'Active membership rows were returned, but workspace details were unavailable. Check workspace read access and the membership-to-workspace relationship.',
        )
        return
      }

      const nextWorkspaceId = nextWorkspaces.some((workspace) => workspace.id === preferredWorkspaceId)
        ? preferredWorkspaceId
        : nextWorkspaces[0]?.id ?? ''

      setWorkspaces(nextWorkspaces)
      setWorkspaceId(nextWorkspaceId)
      setOffice(null)
      setRoster([])
      setRosterError('')
      setOfficeLoad(nextWorkspaceId
        ? { workspaceId: nextWorkspaceId, status: 'loading' }
        : { workspaceId: '', status: 'missing', message: 'No active workspace membership was found for this account.' })
    } catch (error) {
      setWorkspaces([])
      setWorkspaceId('')
      setOffice(null)
      setRoster([])
      setWorkspaceError(error instanceof Error ? error.message : 'Unable to load workspace memberships.')
    }
  }, [])

  useEffect(() => {
    let mounted = true
    void withTimeout(supabase.auth.getSession(), 'Authentication session lookup')
      .then(({ data }) => {
        if (!mounted) return
        setSession(data.session)
        if (!data.session) setLoading(false)
      })
      .catch((error: unknown) => {
        if (!mounted) return
        setAuthError(error instanceof Error ? error.message : 'Unable to load the authentication session.')
        setLoading(false)
      })

    const { data: authListener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!mounted) return
      setLoading(true)
      setAuthError('')
      setSession(nextSession)
      setProfile(null)
      setWorkspaces([])
      setWorkspaceId('')
      setOffice(null)
      setOfficeLoad({ workspaceId: '', status: 'loading' })
      setWorkspaceError('')
      setRoster([])
      setRosterError('')
      if (!nextSession) setLoading(false)
    })

    return () => {
      mounted = false
      authListener.subscription.unsubscribe()
    }
  }, [])

  useEffect(() => {
    if (!session) return
    let disposed = false
    void withTimeout(supabase.auth.getUser(), 'Authenticated user lookup').then(async ({ data: userData, error: userError }) => {
      if (disposed) return
      if (userError || !userData.user) {
        setAuthError(userError?.message ?? 'Unable to verify the current user.')
        setLoading(false)
        return
      }
      const { data: profileData, error: profileError } = await withTimeout(supabase
        .from('users')
        .select('id, display_name, name')
        .eq('auth_id', userData.user.id)
        .maybeSingle(), 'Profile lookup')
      if (disposed) return
      if (profileError || !profileData) {
        setAuthError(profileError?.message ?? 'No user profile is available.')
        setLoading(false)
        return
      }
      setProfile(profileData)
      await loadWorkspaceContext(profileData.id)
      setLoading(false)
    }).catch((error: unknown) => {
      if (disposed) return
      setAuthError(error instanceof Error ? error.message : 'Unable to load your account.')
      setLoading(false)
    })
    return () => { disposed = true }
  }, [session, loadWorkspaceContext])

  useEffect(() => {
    if (!workspaceId || !profile) {
      return
    }
    let disposed = false
    const fetchOffice = async () => {
      try {
        const { data, error } = await withTimeout(supabase
          .from('offices')
          .select('id, workspace_id, map_config, map_version, updated_at')
          .eq('workspace_id', workspaceId)
          .maybeSingle(), 'Office lookup')
        if (disposed) return
        if (error) {
          setOffice(null)
          setOfficeLoad({ workspaceId, status: 'error', message: error.message })
          return
        }
        if (!data) {
          setOffice(null)
          setOfficeLoad({
            workspaceId,
            status: 'missing',
            message: 'No office is visible for this workspace. It may be unavailable to this account or its office record may be missing.',
          })
          return
        }

        const nextOffice = data as Office
        setOffice(nextOffice)
        setOfficeLoad({ workspaceId, status: 'ready' })
        if (officeFetchIdRef.current !== nextOffice.id) {
          officeFetchIdRef.current = nextOffice.id
          const spawn = nextOffice.map_config.spawn as Record<string, unknown> | undefined
          const next = {
            x: typeof spawn?.x === 'number' ? clamp01(spawn.x) : 0.5,
            y: typeof spawn?.y === 'number' ? clamp01(spawn.y) : 0.78,
          }
          setPosition(next)
        }
      } catch (error) {
        if (disposed) return
        setOffice(null)
        setOfficeLoad({
          workspaceId,
          status: 'error',
          message: error instanceof Error ? error.message : 'The office request failed unexpectedly.',
        })
      }
    }

    const fetchRoster = async () => {
      try {
        const { data, error } = await withTimeout(supabase
          .from('workspace_members')
          .select('user_id, profile:users!workspace_members_user_id_fkey(id, display_name, name)')
          .eq('workspace_id', workspaceId)
          .eq('status', 'active'), 'Member directory lookup')
        if (disposed) return
        if (error) throw new Error(error.message)
        const entries = (data ?? []).map((row) => {
          const profileRow = Array.isArray(row.profile) ? row.profile[0] : row.profile
          const name = profileRow?.display_name || profileRow?.name || 'Workspace member'
          return {
            userId: row.user_id as string,
            name,
            color: profileColor(name),
          }
        })
        setRoster(entries)
        setRosterError('')
      } catch (error) {
        if (disposed) return
        setRoster([])
        setRosterError(error instanceof Error ? error.message : 'Unable to load the member directory.')
      }
    }

    void fetchOffice()
    void fetchRoster()

    return () => { disposed = true }
  }, [workspaceId, profile, officeRetry, setPosition])

  useEffect(() => {
    const handleLayoutHint = async (event: Event) => {
      const hint = (event as CustomEvent<{ officeId: string; mapVersion: number }>).detail
      if (!office || hint.officeId !== office.id || hint.mapVersion <= office.map_version) return
      const { data, error } = await supabase
        .from('offices')
        .select('id, workspace_id, map_config, map_version, updated_at')
        .eq('id', office.id)
        .maybeSingle()
      if (!error && data) setOffice(data as Office)
    }
    const handleFocus = () => {
      if (!office) return
      void supabase
        .from('offices')
        .select('id, workspace_id, map_config, map_version, updated_at')
        .eq('id', office.id)
        .maybeSingle()
        .then(({ data, error }) => {
          if (!error && data) setOffice(data as Office)
        })
    }
    window.addEventListener('office-layout-hint', handleLayoutHint)
    window.addEventListener('focus', handleFocus)
    return () => {
      window.removeEventListener('office-layout-hint', handleLayoutHint)
      window.removeEventListener('focus', handleFocus)
    }
  }, [office])

  const handleMapClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!mapRef.current) return
    const target = event.target as HTMLElement
    if (target.closest('button')) return
    const position = normalizePointer(event.clientX, event.clientY, mapRef.current.getBoundingClientRect())
    moveTo(position)
  }

  const login = async (event: React.FormEvent) => {
    event.preventDefault()
    setLoginBusy(true)
    setAuthError('')
    try {
      const { error } = await withTimeout(
        supabase.auth.signInWithPassword({ email, password }),
        'Sign-in request',
      )
      if (error) setAuthError(error.message)
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : 'Sign-in request failed.')
    } finally {
      setLoginBusy(false)
    }
  }

  const logout = async () => {
    try {
      const { error } = await withTimeout(supabase.auth.signOut(), 'Sign-out request')
      if (error) setAuthError(error.message)
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : 'Sign-out request failed.')
    }
  }

  const retryWorkspaceLookup = async () => {
    if (!profile) return
    setWorkspaceRetrying(true)
    try {
      await loadWorkspaceContext(profile.id, workspaceId)
    } finally {
      setWorkspaceRetrying(false)
    }
  }

  if (loading) {
    return <main className="office-loading">Loading your account and workspace access...</main>
  }

  if (!session) {
    return (
      <main className="office-auth">
        <form className="office-auth-card" onSubmit={login}>
          <div className="office-auth-mark">VW</div>
          <p className="office-eyebrow">Virtual Workspace</p>
          <h1>Sign in to your office</h1>
          <label>Email<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} required /></label>
          <label>Password<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} required /></label>
          {authError && <p className="office-error">{authError}</p>}
          <button type="submit" disabled={loginBusy}>{loginBusy ? 'Signing in...' : 'Enter workspace'}</button>
        </form>
      </main>
    )
  }

  const localName = profile?.display_name || profile?.name || 'Workspace member'
  const localColor = profileColor(localName)

  return (
    <main className="office-shell">
      <aside className="office-sidebar">
        <div className="office-brand"><span>VW</span><div><strong>Virtual</strong><small>Workspace</small></div></div>
        <div className="office-user">
          <span className="office-user-dot" style={{ background: localColor }} />
          <div><strong>{localName}</strong><small>Online</small></div>
        </div>
        <nav className="office-workspaces" aria-label="Workspaces">
          {workspaces.map((workspace) => (
            <button
              key={workspace.id}
              className={workspace.id === workspaceId ? 'active' : ''}
              onClick={() => {
                if (workspace.id === workspaceId) return
                setOffice(null)
                setOfficeLoad({ workspaceId: workspace.id, status: 'loading' })
                setWorkspaceId(workspace.id)
              }}
            >
              <span>{workspace.name.slice(0, 1).toUpperCase()}</span>
              {workspace.name}
            </button>
          ))}
        </nav>
        <button className="office-signout" onClick={logout}>Sign out</button>
      </aside>

      <section className="office-main">
        <header className="office-header">
          <div>
            <p className="office-eyebrow">Office</p>
            <h1>{selectedWorkspace?.name ?? 'Workspace'}</h1>
          </div>
          <div className={`office-status office-status-${realtimeStatus}`}>
            <span />
            {realtimeStatus === 'connected' ? 'Live' : !office ? 'Waiting for office' : realtimeStatus}
          </div>
          {office && Object.keys(office.map_config).length === 0 && (
            <div className="office-fallback-label">Local development layout</div>
          )}
        </header>

        {authError && !profile ? (
          <div className="office-empty">
            <h2>Unable to load your account</h2>
            <p>{authError}</p>
            <button type="button" onClick={() => window.location.reload()}>Retry</button>
          </div>
        ) : workspaceError ? (
          <div className="office-empty">
            <h2>Could not check workspace access</h2>
            <p>{workspaceError}</p>
            <button type="button" disabled={workspaceRetrying} onClick={() => void retryWorkspaceLookup()}>
              {workspaceRetrying ? 'Retrying...' : 'Retry workspace lookup'}
            </button>
          </div>
        ) : workspaces.length === 0 ? (
          <div className="office-empty">
            <h2>No active workspace membership</h2>
            <p>This signed-in profile has no workspace membership with active status. Ask a workspace admin to confirm your access, then retry.</p>
            <button type="button" disabled={workspaceRetrying} onClick={() => void retryWorkspaceLookup()}>
              {workspaceRetrying ? 'Checking...' : 'Check again'}
            </button>
          </div>
        ) : !workspaceId ? (
          <div className="office-empty"><h2>Select a workspace to continue</h2></div>
        ) : officeLoad.workspaceId !== workspaceId || officeLoad.status === 'loading' ? (
          <div className="office-empty"><h2>Loading office...</h2><p>Fetching the office for {selectedWorkspace?.name ?? 'this workspace'}.</p></div>
        ) : officeLoad.status === 'missing' || officeLoad.status === 'error' ? (
          <div className="office-empty">
            <h2>{officeLoad.status === 'missing' ? 'Office unavailable' : 'Could not load office'}</h2>
            <p>{officeLoad.message}</p>
            <button
              type="button"
              onClick={() => {
                setOffice(null)
                setOfficeLoad({ workspaceId, status: 'loading' })
                setOfficeRetry((retry) => retry + 1)
              }}
            >
              Retry office lookup
            </button>
          </div>
        ) : !office ? (
          <div className="office-empty">
            <h2>Office state unavailable</h2>
            <p>The office request finished without office data.</p>
            <button
              type="button"
              onClick={() => {
                setOfficeLoad({ workspaceId, status: 'loading' })
                setOfficeRetry((retry) => retry + 1)
              }}
            >
              Retry office lookup
            </button>
          </div>
        ) : (
          <div className="office-content">
            <div
              ref={mapRef}
              className="office-map"
              onClick={handleMapClick}
              role="application"
              aria-label="Virtual office map"
            >
              <div className="office-floor-grid" />
              {obstacles.map((rect, index) => (
                <div
                  key={`${rect.label ?? rect.type ?? 'area'}-${index}`}
                  className={`office-area office-area-${rect.type ?? 'space'}`}
                  style={{
                    left: `${rect.x * 100}%`,
                    top: `${rect.y * 100}%`,
                    width: `${rect.width * 100}%`,
                    height: `${rect.height * 100}%`,
                  }}
                >
                  {rect.label && <span>{rect.label}</span>}
                </div>
              ))}
              <Avatar name={localName} color={localColor} avatarRef={avatarRef} local />
              {Object.values(remoteAvatars).map((avatar) => (
                <Avatar
                  key={avatar.sessionId}
                  name={avatar.name}
                  color={avatar.color}
                  position={{ x: avatar.x, y: avatar.y }}
                  direction={avatar.direction}
                  moving={avatar.moving}
                />
              ))}
              <div className="office-map-hint">WASD / Arrow keys · Click to move</div>
            </div>

            <aside className="office-roster">
              <div className="office-roster-heading">
                <h2>Online</h2>
                <span>{Object.keys(remoteAvatars).length + (realtimeStatus === 'connected' ? 1 : 0)}</span>
              </div>
              {roster.map((member) => {
                const present = member.userId === profile?.id
                  ? realtimeStatus === 'connected'
                  : Object.values(remoteAvatars).some((avatar) => avatar.userId === member.userId)
                return (
                  <div className="office-member" key={member.userId}>
                    <span style={{ background: member.color }}>{member.name.slice(0, 1).toUpperCase()}</span>
                    <div><strong>{member.name}</strong><small>{present ? 'In the office' : 'Away'}</small></div>
                  </div>
                )
              })}
              {rosterError && <p className="office-roster-error">Member list unavailable: {rosterError}</p>}
            </aside>
          </div>
        )}
      </section>
    </main>
  )
}
