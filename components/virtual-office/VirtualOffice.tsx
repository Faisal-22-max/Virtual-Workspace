'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../../app/lib/supabase'
import {
  useOfficeRealtime,
  type OfficeRealtimeIdentity,
  type OfficeRosterEntry,
  type OfficeRow,
} from '../../hooks/useOfficeRealtime'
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

type Account = { authId: string; sessionId: string }
type WorkspaceSelection = { workspaceId: string; officeId?: string }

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
  const [account, setAccount] = useState<Account | null>(null)
  const [profile, setProfile] = useState<{ id: string; display_name: string | null; name: string | null } | null>(null)
  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [workspaceId, setWorkspaceId] = useState('')
  const [office, setOffice] = useState<OfficeRow | null>(null)
  const [officeLoad, setOfficeLoad] = useState<OfficeLoadState>({
    workspaceId: '',
    status: 'loading',
  })
  const [officeRetry, setOfficeRetry] = useState(0)
  const [workspaceError, setWorkspaceError] = useState('')
  const [workspaceRetrying, setWorkspaceRetrying] = useState(false)
  const [roster, setRoster] = useState<OfficeRosterEntry[]>([])
  const [accessNotice, setAccessNotice] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [loginBusy, setLoginBusy] = useState(false)
  const accountRef = useRef<Account | null | undefined>(undefined)
  const selectionRef = useRef<WorkspaceSelection>({ workspaceId: '' })
  const workspaceRequestRef = useRef(0)
  const mapRef = useRef<HTMLDivElement>(null)

  const selectedWorkspace = workspaces.find((workspace) => workspace.id === workspaceId) ?? null
  const activeOffice = office?.workspace_id === workspaceId ? office : null
  const obstacles = useMemo(() => {
    if (!activeOffice) return []
    if (Object.keys(activeOffice.map_config).length > 0) return layoutRects(activeOffice.map_config)
    return fallbackLayout(selectedWorkspace?.office_size, selectedWorkspace?.office_template)
  }, [activeOffice, selectedWorkspace])

  const selectWorkspace = useCallback((id: string) => {
    selectionRef.current = { workspaceId: id }
    setWorkspaceId(id)
    setOffice(null)
    setRoster([])
    setAccessNotice('')
    setOfficeLoad({ workspaceId: id, status: id ? 'loading' : 'missing' })
    setOfficeRetry((retry) => retry + 1)
  }, [])

  const isCurrentOffice = useCallback((identity: OfficeRealtimeIdentity) =>
    accountRef.current?.sessionId === identity.sessionId &&
    selectionRef.current.workspaceId === identity.workspaceId &&
    selectionRef.current.officeId === identity.officeId, [])

  const onOffice = useCallback((row: OfficeRow, identity: OfficeRealtimeIdentity) => {
    if (!isCurrentOffice(identity) || row.id !== identity.officeId || row.workspace_id !== identity.workspaceId) return
    setOffice((current) => current?.id === row.id && current.workspace_id === row.workspace_id &&
      current.map_version < row.map_version ? row : current)
  }, [isCurrentOffice])

  const onRoster = useCallback((entries: OfficeRosterEntry[], identity: OfficeRealtimeIdentity) => {
    if (isCurrentOffice(identity)) setRoster(entries)
  }, [isCurrentOffice])

  const onUnavailable = useCallback((identity: OfficeRealtimeIdentity) => {
    if (!isCurrentOffice(identity)) return
    selectWorkspace('')
    setAccessNotice('This office is no longer available. Select a workspace to continue.')
  }, [isCurrentOffice, selectWorkspace])

  const realtimeContext = useMemo(() => {
    if (!activeOffice || !profile || !account) return null
    return {
      workspaceId: activeOffice.workspace_id,
      officeId: activeOffice.id,
      mapVersion: activeOffice.map_version,
      userId: profile.id,
      sessionId: account.sessionId,
    }
  }, [activeOffice, profile, account])

  const { status: realtimeStatus, remoteAvatars, sendMovement, refreshOffice } =
    useOfficeRealtime(realtimeContext, { onOffice, onRoster, onUnavailable })

  const { avatarRef, setPosition, moveTo } = useAvatarMovement(activeOffice?.id, obstacles, sendMovement)

  const loadWorkspaceContext = useCallback(async (owner: Account, profileId: string) => {
    const request = ++workspaceRequestRef.current
    const current = () => accountRef.current === owner && workspaceRequestRef.current === request
    setWorkspaceError('')
    try {
      const { data: membershipData, error: membershipError } = await withTimeout(supabase
        .from('workspace_members')
        .select('workspace_id, role, status, workspaces(id, name, slug, office_size, office_template)')
        .eq('user_id', profileId)
        .eq('status', 'active'), 'Workspace membership lookup')
      if (!current()) return
      if (membershipError) throw new Error(membershipError.message)

      const nextWorkspaces = (membershipData ?? [])
        .map((row) => Array.isArray(row.workspaces) ? row.workspaces[0] : row.workspaces)
        .filter((workspace) => workspace != null)

      if ((membershipData?.length ?? 0) > 0 && nextWorkspaces.length === 0) {
        throw new Error('Active membership rows were returned, but workspace details were unavailable.')
      }

      const selected = selectionRef.current.workspaceId
      setWorkspaces(nextWorkspaces)
      if (!nextWorkspaces.some((workspace) => workspace.id === selected)) {
        selectWorkspace(nextWorkspaces[0]?.id ?? '')
      }
    } catch (error) {
      if (!current()) return
      setWorkspaces([])
      selectWorkspace('')
      setWorkspaceError(error instanceof Error ? error.message : 'Unable to load workspace memberships.')
    }
  }, [selectWorkspace])

  useEffect(() => {
    let mounted = true
    let receivedAuthEvent = false

    const applyAccount = (authId: string | null) => {
      const previous = accountRef.current
      if (previous !== undefined && (previous?.authId ?? null) === authId) return
      const next = authId ? { authId, sessionId: crypto.randomUUID() } : null
      accountRef.current = next
      workspaceRequestRef.current += 1
      setAccount(next)
      setLoading(!!next)
      setAuthError('')
      setPassword('')
      setProfile(null)
      setWorkspaces([])
      setWorkspaceError('')
      setWorkspaceRetrying(false)
      selectWorkspace('')
    }

    const { data: authListener } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!mounted) return
      receivedAuthEvent = true
      applyAccount(session?.user.id ?? null)
    })

    void withTimeout(supabase.auth.getSession(), 'Authentication session lookup')
      .then(({ data, error }) => {
        if (!mounted || receivedAuthEvent) return
        if (error) throw error
        applyAccount(data.session?.user.id ?? null)
      })
      .catch((error: unknown) => {
        if (!mounted || receivedAuthEvent) return
        setAuthError(error instanceof Error ? error.message : 'Unable to load the authentication session.')
        setLoading(false)
      })

    return () => {
      mounted = false
      authListener.subscription.unsubscribe()
    }
  }, [selectWorkspace])

  useEffect(() => {
    if (!account) return
    let disposed = false
    const current = () => !disposed && accountRef.current === account

    const loadAccount = async () => {
      try {
        const { data: userData, error: userError } = await withTimeout(supabase.auth.getUser(), 'Authenticated user lookup')
        if (!current()) return
        if (userError || userData.user?.id !== account.authId) {
          throw new Error(userError?.message ?? 'Unable to verify the current user.')
        }

        const { data: profileData, error: profileError } = await withTimeout(supabase
          .from('users')
          .select('id, display_name, name')
          .eq('auth_id', account.authId)
          .maybeSingle(), 'Profile lookup')
        if (!current()) return
        if (profileError || !profileData) {
          throw new Error(profileError?.message ?? 'No user profile is available.')
        }
        setProfile(profileData)
        await loadWorkspaceContext(account, profileData.id)
      } catch (error) {
        if (current()) setAuthError(error instanceof Error ? error.message : 'Unable to load your account.')
      } finally {
        if (current()) setLoading(false)
      }
    }

    void loadAccount()
    return () => { disposed = true }
  }, [account, loadWorkspaceContext])

  useEffect(() => {
    if (!account || !workspaceId || !profile) return
    const selection = selectionRef.current
    if (selection.workspaceId !== workspaceId || accountRef.current !== account) return
    const controller = new AbortController()
    const current = () => !controller.signal.aborted &&
      accountRef.current === account && selectionRef.current === selection

    const fetchOffice = async () => {
      try {
        const { data, error } = await withTimeout(supabase
          .from('offices')
          .select('id, workspace_id, map_config, map_version, updated_at')
          .eq('workspace_id', workspaceId)
          .abortSignal(controller.signal)
          .maybeSingle(), 'Office lookup')
        if (!current()) return
        if (error) throw new Error(error.message)
        if (!data || data.workspace_id !== workspaceId) {
          setOfficeLoad({
            workspaceId,
            status: 'missing',
            message: 'No office is visible for this workspace. It may be unavailable to this account or its office record may be missing.',
          })
          return
        }

        const row = data as OfficeRow
        selection.officeId = row.id
        const spawn = row.map_config.spawn as Record<string, unknown> | undefined
        setPosition({
          x: typeof spawn?.x === 'number' ? clamp01(spawn.x) : 0.5,
          y: typeof spawn?.y === 'number' ? clamp01(spawn.y) : 0.78,
        })
        setOffice(row)
        setOfficeLoad({ workspaceId, status: 'ready' })
      } catch (error) {
        if (!current()) return
        setOfficeLoad({
          workspaceId,
          status: 'error',
          message: error instanceof Error ? error.message : 'The office request failed unexpectedly.',
        })
      }
    }

    void fetchOffice()
    return () => controller.abort()
  }, [account, workspaceId, profile, officeRetry, setPosition])

  useEffect(() => {
    window.addEventListener('focus', refreshOffice)
    return () => window.removeEventListener('focus', refreshOffice)
  }, [refreshOffice])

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
    setAuthError('')
    try {
      const { error } = await withTimeout(supabase.auth.signOut(), 'Sign-out request')
      if (error && accountRef.current === account) setAuthError(error.message)
    } catch (error) {
      if (accountRef.current === account) {
        setAuthError(error instanceof Error ? error.message : 'Sign-out request failed.')
      }
    }
  }

  const retryWorkspaceLookup = async () => {
    if (!profile || !account) return
    setWorkspaceRetrying(true)
    try {
      await loadWorkspaceContext(account, profile.id)
    } finally {
      if (accountRef.current === account) setWorkspaceRetrying(false)
    }
  }

  if (loading) {
    return <main className="office-loading">Loading your account and workspace access...</main>
  }

  if (!account) {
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
                selectWorkspace(workspace.id)
              }}
            >
              <span>{workspace.name.slice(0, 1).toUpperCase()}</span>
              {workspace.name}
            </button>
          ))}
        </nav>
        {authError && profile && <p className="office-error" role="alert">{authError}</p>}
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
            {realtimeStatus === 'connected' ? 'Live' : !activeOffice ? 'Waiting for office' : realtimeStatus}
          </div>
          {activeOffice && Object.keys(activeOffice.map_config).length === 0 && (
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
          <div className="office-empty">
            <h2>Select a workspace to continue</h2>
            {accessNotice && <p role="status">{accessNotice}</p>}
          </div>
        ) : officeLoad.workspaceId !== workspaceId || officeLoad.status === 'loading' ? (
          <div className="office-empty"><h2>Loading office...</h2><p>Fetching the office for {selectedWorkspace?.name ?? 'this workspace'}.</p></div>
        ) : officeLoad.status === 'missing' || officeLoad.status === 'error' ? (
          <div className="office-empty">
            <h2>{officeLoad.status === 'missing' ? 'Office unavailable' : 'Could not load office'}</h2>
            <p>{officeLoad.message}</p>
            <button
              type="button"
              onClick={() => selectWorkspace(workspaceId)}
            >
              Retry office lookup
            </button>
          </div>
        ) : !activeOffice ? (
          <div className="office-empty">
            <h2>Office state unavailable</h2>
            <p>The office request finished without office data.</p>
            <button
              type="button"
              onClick={() => selectWorkspace(workspaceId)}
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
            </aside>
          </div>
        )}
      </section>
    </main>
  )
}
