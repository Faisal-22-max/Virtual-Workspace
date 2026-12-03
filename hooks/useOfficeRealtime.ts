'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { supabase } from '../app/lib/supabase'
import {
  isOfficeBroadcast,
  isOfficePresence,
  officeTopic,
  type OfficeDirection,
  type OfficePresence,
  type PlayerMoved,
  type PlayerStopped,
  type OfficeLayoutUpdated,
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

type RosterEntry = { userId: string; name: string; color: string }

type Context = {
  workspaceId: string
  officeId: string
  userId: string
  sessionId: string
  roster: RosterEntry[]
}

export function useOfficeRealtime(context: Context | null) {
  const channelRef = useRef<RealtimeChannel | null>(null)
  const contextRef = useRef(context)
  const sequenceRef = useRef(-1)
  const latestSequences = useRef<Record<string, number>>({})
  const trackedRef = useRef(false)
  const [status, setStatus] = useState<'connecting' | 'connected' | 'error' | 'offline'>('offline')
  const [remoteAvatars, setRemoteAvatars] = useState<Record<string, RemoteAvatar>>({})

  useEffect(() => {
    contextRef.current = context
  }, [context])

  const recheckAndTrack = useCallback(async (channel: RealtimeChannel) => {
    const current = contextRef.current
    if (!current) return
    if (channelRef.current !== channel) return

    try {
      const [officeResult, userResult, rosterResult] = await Promise.all([
        supabase
          .from('offices')
          .select('id')
          .eq('id', current.officeId)
          .eq('workspace_id', current.workspaceId)
          .maybeSingle(),
        supabase.auth.getUser(),
        supabase
          .from('workspace_members')
          .select('user_id, profile:users!workspace_members_user_id_fkey(id, display_name, name)')
          .eq('workspace_id', current.workspaceId)
          .eq('status', 'active'),
      ])
      const { data: office, error: officeError } = officeResult
      const { data: user, error: userError } = userResult

      if (officeError || !office) {
        if (officeError) setStatus('error')
        else {
          trackedRef.current = false
          setStatus('offline')
          if (channelRef.current === channel) supabase.removeChannel(channel)
        }
        return
      }
      if (userError) {
        trackedRef.current = false
        setStatus('error')
        return
      }
      if (!user.user) {
        trackedRef.current = false
        setStatus('offline')
        return
      }

      if (rosterResult.error) {
        trackedRef.current = false
        setStatus('error')
        return
      }

      const refreshedRoster = (rosterResult.data ?? []).map((row) => {
        const profileRow = Array.isArray(row.profile) ? row.profile[0] : row.profile
        const name = profileRow?.display_name || profileRow?.name || 'Workspace member'
        let hash = 0
        for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
        return {
          userId: row.user_id as string,
          name,
          color: `hsl(${hash % 360} 72% 58%)`,
        }
      })
      contextRef.current = { ...current, roster: refreshedRoster }

      const presence: OfficePresence = {
        userId: current.userId,
        workspaceId: current.workspaceId,
        officeId: current.officeId,
        sessionId: current.sessionId,
        joinedAt: new Date().toISOString(),
      }

      const result = await channel.track(presence)
      if (channelRef.current !== channel || contextRef.current?.sessionId !== current.sessionId) return
      if (typeof result === 'string' && result === 'ok') {
        trackedRef.current = true
        setStatus('connected')
      } else {
        trackedRef.current = false
        setStatus('error')
      }
    } catch {
      if (channelRef.current === channel) {
        trackedRef.current = false
        setStatus('error')
      }
    }
  }, [])

  useEffect(() => {
    if (!context) {
      if (channelRef.current) supabase.removeChannel(channelRef.current)
      channelRef.current = null
      trackedRef.current = false
      queueMicrotask(() => {
        setRemoteAvatars({})
        setStatus('offline')
      })
      return
    }

    let disposed = false
    trackedRef.current = false
    queueMicrotask(() => {
      setStatus('connecting')
      setRemoteAvatars({})
    })
    latestSequences.current = {}
    const channel = supabase.channel(officeTopic(context.workspaceId), {
      config: {
        private: true,
        presence: { key: context.sessionId },
        broadcast: { self: false },
      },
    })
    channelRef.current = channel

    const reconcilePresence = () => {
      if (disposed) return
      const current = contextRef.current
      if (!current) return
      const state = channel.presenceState()
      const sessions: OfficePresence[] = []

      Object.values(state).forEach((entries) => {
        entries.forEach((entry) => {
          const meta = entry as unknown as Record<string, unknown>
          const presence = {
            userId: meta.userId,
            workspaceId: meta.workspaceId,
            officeId: meta.officeId,
            sessionId: meta.sessionId,
            joinedAt: meta.joinedAt,
          }
          if (
            typeof presence.userId !== 'string' ||
            typeof presence.workspaceId !== 'string' ||
            typeof presence.officeId !== 'string' ||
            typeof presence.sessionId !== 'string' ||
            typeof presence.joinedAt !== 'string'
          ) return
          if (isOfficePresence(presence, {
            workspaceId: current.workspaceId,
            officeId: current.officeId,
            presenceKey: presence.sessionId,
          })) sessions.push(presence)
        })
      })

      const rosterIds = new Set(current.roster.map((entry) => entry.userId))
      const eligible = sessions.filter((session) => rosterIds.has(session.userId))
      const grouped = new Map<string, OfficePresence[]>()
      eligible.forEach((session) => {
        const sessionsForUser = grouped.get(session.userId) ?? []
        sessionsForUser.push(session)
        grouped.set(session.userId, sessionsForUser)
      })

      setRemoteAvatars((previous) => {
        const next: Record<string, RemoteAvatar> = {}
        grouped.forEach((sessions, userId) => {
          if (userId === current.userId) return
          sessions.sort((a, b) => a.sessionId.localeCompare(b.sessionId))
          const controlling = sessions[0]
          const rosterEntry = current.roster.find((entry) => entry.userId === userId)
          if (!rosterEntry) return
          const existing = previous[controlling.sessionId]
          next[controlling.sessionId] = {
            userId,
            sessionId: controlling.sessionId,
            name: rosterEntry.name,
            color: rosterEntry.color,
            x: existing?.x ?? 0.5,
            y: existing?.y ?? 0.5,
            direction: existing?.direction ?? 'down',
            moving: existing?.moving ?? false,
          }
        })
        return next
      })
    }

    channel
      .on('presence', { event: 'sync' }, reconcilePresence)
      .on('presence', { event: 'join' }, reconcilePresence)
      .on('presence', { event: 'leave' }, reconcilePresence)
      .on('broadcast', { event: 'player_moved' }, ({ payload }) => {
        if (disposed || !isOfficeBroadcast('player_moved', payload, {
          officeId: context.officeId,
          lastSequence: latestSequences.current[payload?.sessionId] ?? -1,
        })) return
        const movement = payload as PlayerMoved
        latestSequences.current[movement.sessionId] = movement.sequence
        setRemoteAvatars((previous) => {
          const existing = previous[movement.sessionId]
          if (!existing) return previous
          return {
            ...previous,
            [movement.sessionId]: { ...existing, x: movement.x, y: movement.y, direction: movement.direction, moving: true },
          }
        })
      })
      .on('broadcast', { event: 'player_stopped' }, ({ payload }) => {
        if (disposed || !isOfficeBroadcast('player_stopped', payload, {
          officeId: context.officeId,
          lastSequence: latestSequences.current[payload?.sessionId] ?? -1,
        })) return
        const movement = payload as PlayerStopped
        latestSequences.current[movement.sessionId] = movement.sequence
        setRemoteAvatars((previous) => {
          const existing = previous[movement.sessionId]
          if (!existing) return previous
          return {
            ...previous,
            [movement.sessionId]: { ...existing, x: movement.x, y: movement.y, direction: movement.direction, moving: false },
          }
        })
      })
      .on('broadcast', { event: 'office_layout_updated' }, ({ payload }) => {
        if (!isOfficeBroadcast('office_layout_updated', payload, { officeId: context.officeId })) return
        const hint = payload as OfficeLayoutUpdated
        window.dispatchEvent(new CustomEvent('office-layout-hint', { detail: hint }))
      })

    void Promise.resolve(supabase.realtime.setAuth()).catch(() => {
      if (!disposed && channelRef.current === channel) setStatus('error')
    })
    channel.subscribe((channelStatus) => {
      if (disposed) return
      if (channelStatus === 'SUBSCRIBED') {
        setStatus('connecting')
        void recheckAndTrack(channel)
      } else if (
        channelStatus === 'CHANNEL_ERROR' ||
        channelStatus === 'TIMED_OUT' ||
        channelStatus === 'CLOSED'
      ) {
        setStatus('error')
        setRemoteAvatars({})
      }
    })

    return () => {
      disposed = true
      if (channelRef.current === channel) channelRef.current = null
      supabase.removeChannel(channel)
    }
  }, [context, recheckAndTrack])

  const sendMovement = useCallback((
    event: 'player_moved' | 'player_stopped',
    position: { x: number; y: number },
    direction: OfficeDirection,
  ) => {
    const channel = channelRef.current
    const current = contextRef.current
    if (!channel || !current || status !== 'connected' || !trackedRef.current) return

    sequenceRef.current += 1
    const payload: PlayerMoved = {
      officeId: current.officeId,
      sessionId: current.sessionId,
      x: position.x,
      y: position.y,
      direction,
      sequence: sequenceRef.current,
    }
    void channel.send({ type: 'broadcast', event, payload })
  }, [status])

  const publishLayoutUpdate = useCallback((mapVersion: number) => {
    const channel = channelRef.current
    const current = contextRef.current
    if (!channel || !current || status !== 'connected') return
    void channel.send({
      type: 'broadcast',
      event: 'office_layout_updated',
      payload: { officeId: current.officeId, mapVersion },
    })
  }, [status])

  return { status, remoteAvatars, sendMovement, publishLayoutUpdate }
}
