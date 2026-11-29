'use client'

import { useCallback, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { supabase } from '../app/lib/supabase'
import {
  isOfficeBroadcast,
  isOfficePresence,
  officeTopic,
  type OfficeDirection,
  type OfficePresence,
} from '../lib/office-realtime'

export type RemoteAvatar = {
  userId: string
  sessionId: string
  name: string
  color: string
  x: number
  y: number
  direction: OfficeDirection
  moving: boolean
}

export type OfficeRosterEntry = { userId: string; name: string; color: string }

export type OfficeRow = {
  id: string
  workspace_id: string
  map_config: Record<string, unknown>
  map_version: number
  updated_at: string
}

export type OfficeRealtimeIdentity = {
  workspaceId: string
  officeId: string
  userId: string
  sessionId: string
}

type Context = OfficeRealtimeIdentity & { mapVersion: number }
type Callbacks = {
  onOffice: (office: OfficeRow, identity: OfficeRealtimeIdentity) => void
  onUnavailable: (identity: OfficeRealtimeIdentity) => void
  onRoster: (roster: OfficeRosterEntry[], identity: OfficeRealtimeIdentity) => void
}
type Status = 'connecting' | 'connected' | 'error' | 'offline'
type MovementEvent = 'player_moved' | 'player_stopped'
type Transport = {
  channel: RealtimeChannel
  joined: boolean
  tracked: boolean
  synced: boolean
}
type Retry = { count: number; timer?: ReturnType<typeof setTimeout> }
type Request = { controller: AbortController; timeout: ReturnType<typeof setTimeout> }
type Controller = {
  refreshOffice: () => void
  sendMovement: (event: MovementEvent, position: { x: number; y: number }, direction: OfficeDirection) => void
  publishLayoutUpdate: (mapVersion: number) => void
}

const RETRY_DELAYS = [500, 1_000, 2_000, 4_000]
const REQUEST_TIMEOUT_MS = 15_000
const EMPTY_AVATARS: Record<string, RemoteAvatar> = {}
let channelRemoval = Promise.resolve()
const retiredChannels = new WeakSet<RealtimeChannel>()

async function removeOfficeChannel(channel: RealtimeChannel) {
  retiredChannels.add(channel)
  const result = await supabase.removeChannel(channel).catch(() => 'error')
  if (result === 'ok') return
  // A leave timeout can unregister the channel without tearing down the adapter.
  if (supabase.getChannels().includes(channel)) await channel.unsubscribe(1).catch(() => undefined)
  channel.teardown()
}

function startRequest(): Request {
  const controller = new AbortController()
  return { controller, timeout: setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS) }
}

function cancelRequest(request: Request | undefined) {
  if (!request) return
  clearTimeout(request.timeout)
  request.controller.abort()
}

function clearRetry(recovery: Retry) {
  clearTimeout(recovery.timer)
  recovery.timer = undefined
}

function retry(recovery: Retry, action: () => void) {
  if (recovery.timer || recovery.count >= RETRY_DELAYS.length) return
  recovery.timer = setTimeout(() => {
    recovery.timer = undefined
    action()
  }, RETRY_DELAYS[recovery.count++])
}

export async function fetchOfficeRoster(workspaceId: string, signal?: AbortSignal): Promise<OfficeRosterEntry[]> {
  const query = supabase
    .from('workspace_members')
    .select('user_id, profile:users!workspace_members_user_id_fkey(id, display_name, name)')
    .eq('workspace_id', workspaceId)
    .eq('status', 'active')
  const { data, error } = await (signal ? query.abortSignal(signal) : query)
  if (error) throw new Error(error.message)
  return (data ?? []).map((row) => {
    const profile = Array.isArray(row.profile) ? row.profile[0] : row.profile
    const name = profile?.display_name || profile?.name || 'Workspace member'
    let hash = 0
    for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
    return { userId: row.user_id as string, name, color: `hsl(${hash % 360} 72% 58%)` }
  })
}

function getSpawn(map: OfficeRow['map_config']) {
  const spawn = map.spawn as { x?: unknown; y?: unknown } | undefined
  const coordinate = (value: unknown, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : fallback
  return { x: coordinate(spawn?.x, 0.5), y: coordinate(spawn?.y, 0.78) }
}

export function useOfficeRealtime(context: Context | null, callbacks: Callbacks) {
  const workspaceId = context?.workspaceId
  const officeId = context?.officeId
  const userId = context?.userId
  const sessionId = context?.sessionId
  const scopeKey = context ? `${workspaceId}/${officeId}/${userId}/${sessionId}` : ''
  const currentContext = useEffectEvent(() => context)
  const notifyOffice = useEffectEvent(callbacks.onOffice)
  const notifyUnavailable = useEffectEvent(callbacks.onUnavailable)
  const notifyRoster = useEffectEvent(callbacks.onRoster)
  const controller = useRef<Controller | null>(null)
  const sender = useRef({ sessionId: '', sequence: -1 })
  const [view, setView] = useState<{ key: string; status: Status; avatars: Record<string, RemoteAvatar> }>({
    key: '', status: 'offline', avatars: EMPTY_AVATARS,
  })

  useLayoutEffect(() => {
    if (!workspaceId || !officeId || !userId || !sessionId) return
    const identity = { workspaceId, officeId, userId, sessionId }
    if (sender.current.sessionId !== sessionId) sender.current = { sessionId, sequence: -1 }

    let roster = new Map<string, OfficeRosterEntry>()
    let latestOffice: OfficeRow | undefined
    const controls = new Map<string, string>()
    const receivedSequences = new Map<string, number>()
    const checkedUnknownUsers = new Set<string>()
    let avatars = EMPTY_AVATARS
    let status: Status = 'connecting'
    let ready = false
    let stopped = false
    let transport: Transport | undefined
    let opening = false
    let validation: Request | undefined
    let rosterRequest: Request | undefined
    const validationRetry: Retry = { count: 0 }
    const openRetry: Retry = { count: 0 }
    let validatingFocus = false
    let pendingFocus = false
    let pendingHint = 0

    const render = () => setView({ key: scopeKey, status, avatars })
    const setStatus = (next: Status) => {
      status = next
      render()
    }
    const pause = (next: Status) => {
      ready = false
      avatars = EMPTY_AVATARS
      setStatus(next)
    }
    const cancelValidation = () => {
      cancelRequest(validation)
      validation = undefined
      cancelRequest(rosterRequest)
      rosterRequest = undefined
      validatingFocus = false
      pendingFocus = false
      pendingHint = 0
      clearRetry(validationRetry)
    }
    const removeTransport = () => {
      const previous = transport
      transport = undefined
      if (previous) {
        // The SDK reuses a channel for the same topic until removal completes.
        channelRemoval = removeOfficeChannel(previous.channel).catch(() => undefined)
      }
    }
    const stop = () => {
      stopped = true
      ready = false
      cancelValidation()
      clearRetry(openRetry)
      removeTransport()
    }
    const unavailable = () => {
      stop()
      pause('offline')
      notifyUnavailable(identity)
    }
    const latestVersion = () => Math.max(latestOffice?.map_version ?? 0, currentContext()?.mapVersion ?? 0)
    const canPush = (current: Transport) => current.channel.state === 'joined' && supabase.realtime.isConnected()
    const applyRoster = (entries: OfficeRosterEntry[]) => {
      if (!entries.some((entry) => entry.userId === userId)) {
        unavailable()
        return false
      }
      roster = new Map(entries.map((entry) => [entry.userId, entry]))
      notifyRoster(entries, identity)
      return true
    }

    const reconcile = (current: Transport) => {
      if (!ready || transport !== current || !current.synced) return
      const groups = new Map<string, string[]>()
      const unknown = new Set<string>()
      for (const [presenceKey, entries] of Object.entries(current.channel.presenceState())) {
        const claims = new Set<string>()
        for (const entry of entries) {
          const meta = entry as Partial<OfficePresence>
          const presence = {
            userId: meta.userId, workspaceId: meta.workspaceId, officeId: meta.officeId,
            sessionId: meta.sessionId, joinedAt: meta.joinedAt,
          }
          if (!isOfficePresence(presence, { workspaceId, officeId, presenceKey })) continue
          claims.add(presence.userId)
        }
        // A key that claims several profiles cannot safely control any of their avatars.
        if (claims.size !== 1) continue
        const profileId = [...claims][0]
        if (!roster.has(profileId)) {
          unknown.add(profileId)
          continue
        }
        if (profileId === userId || presenceKey === sessionId) continue
        const sessions = groups.get(profileId) ?? []
        sessions.push(presenceKey)
        groups.set(profileId, sessions)
      }

      const next: Record<string, RemoteAvatar> = {}
      for (const previousUserId of controls.keys()) {
        if (!groups.has(previousUserId)) controls.delete(previousUserId)
      }
      for (const [profileId, sessions] of groups) {
        const previous = controls.get(profileId)
        const controlling = previous && sessions.includes(previous) ? previous : sessions.sort()[0]
        controls.set(profileId, controlling)
        const member = roster.get(profileId)!
        const existing = avatars[controlling]
        next[controlling] = {
          ...(existing ?? { ...getSpawn(latestOffice?.map_config ?? {}), direction: 'down', moving: false }),
          userId: profileId, sessionId: controlling, name: member.name, color: member.color,
        }
      }
      avatars = next
      render()

      for (const profileId of checkedUnknownUsers) {
        if (!unknown.has(profileId)) checkedUnknownUsers.delete(profileId)
      }
      const unchecked = [...unknown].filter((profileId) => !checkedUnknownUsers.has(profileId))
      if (!unchecked.length || rosterRequest) return
      for (const profileId of unchecked) checkedUnknownUsers.add(profileId)
      const request = startRequest()
      rosterRequest = request
      const { signal } = request.controller
      void fetchOfficeRoster(workspaceId, signal).then((entries) => {
        if (stopped || transport !== current || rosterRequest !== request) return
        if (signal.aborted) throw new Error('Member directory lookup timed out')
        rosterRequest = undefined
        if (applyRoster(entries)) reconcile(current)
      }).catch(() => {
        if (rosterRequest !== request) return
        for (const profileId of unchecked) checkedUnknownUsers.delete(profileId)
      }).finally(() => {
        clearTimeout(request.timeout)
        if (rosterRequest === request) rosterRequest = undefined
      })
    }

    const validate = async (hint = 0, focus = false) => {
      if (stopped || validationRetry.timer) return
      if (validation) {
        pendingHint = Math.max(pendingHint, hint)
        pendingFocus ||= focus && !validatingFocus
        return
      }
      const request = startRequest()
      const { signal } = request.controller
      const current = transport
      const joined = current?.joined ?? false
      validation = request
      validatingFocus = focus
      let succeeded = false
      try {
        const { data, error } = await supabase.from('offices')
          .select('id, workspace_id, map_config, map_version, updated_at')
          .eq('id', officeId).eq('workspace_id', workspaceId)
          .abortSignal(signal).maybeSingle()
        if (stopped || validation !== request) return
        if (signal.aborted || error) throw new Error(error?.message ?? 'Office lookup timed out')
        if (!data) {
          unavailable()
          return
        }
        const office = data as OfficeRow
        if (office.id !== officeId || office.workspace_id !== workspaceId) throw new Error('Unexpected office row')
        if (office.map_version >= latestVersion()) {
          latestOffice = office
          notifyOffice(office, identity)
        }

        // A pre-join access probe must never resume sending or track for a later join.
        if (joined && current && transport === current) {
          if (!current.tracked) {
            const entries = await fetchOfficeRoster(workspaceId, signal)
            if (stopped || validation !== request) return
            if (signal.aborted) throw new Error('Member directory lookup timed out')
            if (!applyRoster(entries)) return
            if (!canPush(current)) throw new Error('Office channel disconnected before tracking')
            clearTimeout(request.timeout)
            const presence: OfficePresence = { ...identity, joinedAt: new Date().toISOString() }
            const result = await current.channel.track(presence)
            if (stopped || validation !== request) return
            if (result !== 'ok') throw new Error('Presence tracking failed')
            current.tracked = true
          }
          ready = true
          openRetry.count = 0
          setStatus('connected')
          reconcile(current)
        }
        succeeded = true
        validationRetry.count = 0
      } catch {
        if (stopped || validation !== request) return
        pause('error')
        retry(validationRetry, () => { void validate(hint, focus) })
      } finally {
        clearTimeout(request.timeout)
        if (validation === request) {
          validation = undefined
          validatingFocus = false
          if (succeeded) {
            const refreshOnFocus = pendingFocus
            const nextHint = pendingHint
            pendingFocus = false
            pendingHint = 0
            if (refreshOnFocus || nextHint > latestVersion()) void validate(nextHint, refreshOnFocus)
          }
        }
      }
    }

    const receiveMovement = (current: Transport, event: MovementEvent, payload: unknown) => {
      if (!ready || transport !== current || !isOfficeBroadcast(event, payload, { officeId })) return
      const existing = avatars[payload.sessionId]
      if (!existing || payload.sequence <= (receivedSequences.get(payload.sessionId) ?? -1)) return
      receivedSequences.set(payload.sessionId, payload.sequence)
      avatars = {
        ...avatars,
        [payload.sessionId]: { ...existing, x: payload.x, y: payload.y,
          direction: payload.direction, moving: event === 'player_moved' },
      }
      render()
    }

    const open = async () => {
      if (stopped || opening || transport) return
      opening = true
      try {
        await channelRemoval
        if (stopped) return
        await supabase.realtime.setAuth()
        if (stopped) return
        const channel = supabase.channel(officeTopic(workspaceId), {
          config: { private: true, presence: { key: sessionId }, broadcast: { self: false } },
        })
        if (retiredChannels.has(channel)) throw new Error('Previous office channel is still closing')
        const current = { channel, joined: false, synced: false, tracked: false }
        transport = current
        channel.on('presence', { event: 'sync' }, () => {
          if (transport !== current || !current.joined) return
          current.synced = true
          reconcile(current)
        }).on('broadcast', { event: 'player_moved' }, ({ payload }) => {
          receiveMovement(current, 'player_moved', payload)
        }).on('broadcast', { event: 'player_stopped' }, ({ payload }) => {
          receiveMovement(current, 'player_stopped', payload)
        }).on('broadcast', { event: 'office_layout_updated' }, ({ payload }) => {
          if (!current.joined || transport !== current || !isOfficeBroadcast('office_layout_updated', payload, { officeId })) return
          if (payload.mapVersion > latestVersion()) void validate(payload.mapVersion)
        }).subscribe((next) => {
          if (stopped || transport !== current) return
          if (next === 'SUBSCRIBED') {
            if (current.joined) return
            cancelValidation()
            validationRetry.count = 0
            current.joined = true
            checkedUnknownUsers.clear()
            setStatus('connecting')
            void validate()
          } else if (next === 'CHANNEL_ERROR' || next === 'TIMED_OUT' || next === 'CLOSED') {
            if (current.joined) cancelValidation()
            current.joined = false
            current.tracked = false
            current.synced = false
            pause('error')
            if (next === 'CLOSED') {
              cancelValidation()
              removeTransport()
              void validate()
              retry(openRetry, () => { void open() })
            } else {
              // The SDK rejoins this channel. Check access even if it never rejoins.
              void validate()
            }
          }
        })
      } catch {
        if (stopped) return
        removeTransport()
        pause('error')
        retry(openRetry, () => { void open() })
      } finally {
        opening = false
      }
    }

    const canSend = (current: Transport | undefined): current is Transport =>
      ready && !!current?.tracked && canPush(current)

    controller.current = {
      refreshOffice: () => {
        if (stopped) return
        if (!validationRetry.timer) validationRetry.count = 0
        void validate(0, true)
        if (!openRetry.timer) {
          openRetry.count = 0
          void open()
        }
      },
      sendMovement: (event, position, direction) => {
        if (!canSend(transport)) return
        const payload = { officeId, sessionId, x: position.x, y: position.y, direction, sequence: sender.current.sequence + 1 }
        if (!isOfficeBroadcast(event, payload, { officeId })) return
        sender.current.sequence = payload.sequence
        void transport.channel.send({ type: 'broadcast', event, payload }).catch(() => undefined)
      },
      publishLayoutUpdate: (mapVersion) => {
        if (!canSend(transport)) return
        const payload = { officeId, mapVersion }
        if (!isOfficeBroadcast('office_layout_updated', payload, { officeId })) return
        void transport.channel.send({ type: 'broadcast', event: 'office_layout_updated', payload }).catch(() => undefined)
      },
    }
    queueMicrotask(() => {
      if (stopped) return
      render()
      void open()
    })
    return () => {
      stop()
      controller.current = null
    }
  }, [workspaceId, officeId, userId, sessionId, scopeKey])

  const refreshOffice = useCallback(() => controller.current?.refreshOffice(), [])
  const sendMovement = useCallback<Controller['sendMovement']>((...args) => {
    controller.current?.sendMovement(...args)
  }, [])
  const publishLayoutUpdate = useCallback<Controller['publishLayoutUpdate']>((mapVersion) => {
    controller.current?.publishLayoutUpdate(mapVersion)
  }, [])

  return {
    status: !scopeKey ? 'offline' : view.key === scopeKey ? view.status : 'connecting',
    remoteAvatars: scopeKey && view.key === scopeKey ? view.avatars : EMPTY_AVATARS,
    sendMovement,
    publishLayoutUpdate,
    refreshOffice,
  } as const
}
