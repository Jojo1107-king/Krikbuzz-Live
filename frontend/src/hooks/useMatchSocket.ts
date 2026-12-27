import { useEffect, useRef, useState } from 'react'
import type { BallEvent, ChatEvent, CommentaryEvent, LeaderboardEvent } from '../types/match'

type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting'

export function useMatchSocket(
  matchId: string,
  latestSequence: number,
  handlers: {
    onBall: (event: BallEvent) => void
    onCommentary: (event: CommentaryEvent) => void
    onChat: (event: ChatEvent) => void
    onLeaderboard: (event: LeaderboardEvent) => void
  },
) {
  const [status, setStatus] = useState<ConnectionStatus>('connecting')
  const socketRef = useRef<WebSocket | null>(null)
  const seqRef = useRef(latestSequence)
  const seenRef = useRef(new Set<number>())
  const handlersRef = useRef(handlers)
  useEffect(() => {
    handlersRef.current = handlers
  }, [handlers])

  useEffect(() => {
    seqRef.current = latestSequence
  }, [latestSequence])

  useEffect(() => {
    let disposed = false
    let retryTimer: number | undefined

    const connect = () => {
      if (disposed) return
      setStatus(socketRef.current ? 'reconnecting' : 'connecting')
      const wsBase =
        (import.meta.env.VITE_WS_URL as string | undefined) ??
        (import.meta.env.VITE_API_URL as string | undefined)?.replace(/^http/, 'ws') ??
        (import.meta.env.DEV ? 'ws://localhost:4000' : '')
      const socket = new WebSocket(
        `${wsBase.replace(/\/$/, '')}/ws?matchId=${encodeURIComponent(matchId)}&since=${seqRef.current}`,
      )
      socketRef.current = socket

      socket.onopen = () => setStatus('connected')
      socket.onmessage = (message) => {
        try {
          const event = JSON.parse(message.data as string) as
            BallEvent | CommentaryEvent | ChatEvent | LeaderboardEvent
          if (event.matchId !== matchId) return
          if (event.type === 'ball') {
            if (seenRef.current.has(event.seq)) return
            seenRef.current.add(event.seq)
            seqRef.current = Math.max(seqRef.current, event.seq)
            handlersRef.current.onBall(event)
          } else if (event.type === 'commentary') {
            handlersRef.current.onCommentary(event)
          } else if (event.type === 'chat') {
            handlersRef.current.onChat(event)
          } else if (event.type === 'leaderboard') {
            handlersRef.current.onLeaderboard(event)
          }
        } catch {
          // Ignore malformed non-application frames.
        }
      }
      socket.onclose = () => {
        if (disposed) return
        setStatus('reconnecting')
        retryTimer = window.setTimeout(connect, 1500)
      }
      socket.onerror = () => socket.close()
    }

    connect()
    return () => {
      disposed = true
      if (retryTimer) window.clearTimeout(retryTimer)
      socketRef.current?.close()
      socketRef.current = null
    }
  }, [matchId])

  return { status, latestSequence }
}
