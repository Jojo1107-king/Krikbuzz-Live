import { useCallback, useEffect, useMemo, useState } from 'react'
import { useParams } from 'react-router-dom'
import { Radio, Wifi, WifiOff } from 'lucide-react'
import { api, getErrorMessage } from '../services/api'
import { useMatchSocket } from '../hooks/useMatchSocket'
import type {
  Ball,
  BallEvent,
  ChatEvent,
  CommentaryEvent,
  LeaderboardEntry,
  LeaderboardEvent,
  Match,
} from '../types/match'
import { PredictionsPanel } from '../components/PredictionsPanel'
import { ChatPanel } from '../components/ChatPanel'
import { AskMatchPanel } from '../components/AskMatchPanel'
import { deliveryLabel, mergeBallBySequence } from '../utils/match'
import { Card, StatusBadge } from '../components/ui'

function DeliveryPill({ ball }: { ball: Ball }) {
  const tone = ball.wicket
    ? 'bg-[#DC2626] text-white border-[#DC2626]'
    : ball.totalRuns >= 4
      ? 'bg-[#F97316] text-white border-[#F97316]'
      : ball.totalRuns === 0
        ? 'bg-[#F1F5F9] text-[#64748B] border-[#E2E8F0]'
        : 'bg-[#DBEAFE] text-[#1D4ED8] border-[#BFDBFE]'
  return (
    <span
      title={`${ball.deliveryType}: ${ball.totalRuns} runs`}
      className={`grid size-10 shrink-0 place-items-center rounded-full border text-xs font-black ${tone}`}
    >
      {deliveryLabel(ball)}
    </span>
  )
}

export function MatchPage() {
  const { id = 'demo' } = useParams()
  const [match, setMatch] = useState<Match | null>(null)
  const [balls, setBalls] = useState<Ball[]>([])
  const [commentary, setCommentary] = useState<Record<number, CommentaryEvent['commentary']>>({})
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([])
  const [chatEvents, setChatEvents] = useState<ChatEvent[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    Promise.all([
      api.get<{ match: Match }>(`/api/matches/${id}`),
      api.get<{ balls: Ball[] }>(`/api/matches/${id}/balls?since=0`),
    ])
      .then(([matchResult, ballResult]) => {
        setMatch(matchResult.data.match)
        setBalls(ballResult.data.balls)
      })
      .catch((caught) => setError(getErrorMessage(caught, 'Match could not be loaded')))
      .finally(() => setLoading(false))
  }, [id])

  const latestSequence = balls.at(-1)?.seq ?? 0
  const clearChatEvents = useCallback(() => setChatEvents([]), [])
  const handleBall = useCallback((event: BallEvent) => {
    setBalls((current) => mergeBallBySequence(current, event.ball))
    setMatch((current) => {
      if (!current) return current
      const innings = current.innings.map((row) =>
        row.innings_number === event.score.inningsNumber
          ? {
              ...row,
              runs: event.score.runs,
              wickets: event.score.wickets,
              legal_balls: event.score.legalBalls,
              overs: event.score.overs,
              runRate: event.score.runRate,
            }
          : row,
      )
      return {
        ...current,
        innings,
        currentInnings:
          innings.find(
            (row) => row.innings_number === event.score.inningsNumber && !row.is_complete,
          ) ?? current.currentInnings,
      }
    })
  }, [])
  const handleCommentary = useCallback((event: CommentaryEvent) => {
    setCommentary((current) => ({ ...current, [event.seq]: event.commentary }))
  }, [])
  const handleChat = useCallback((event: ChatEvent) => {
    setChatEvents((current) => [...current, event])
  }, [])
  const handleLeaderboard = useCallback((event: LeaderboardEvent) => {
    setLeaderboard(event.leaderboard)
  }, [])
  const { status } = useMatchSocket(id, latestSequence, {
    onBall: handleBall,
    onCommentary: handleCommentary,
    onChat: handleChat,
    onLeaderboard: handleLeaderboard,
  })

  const currentInnings = match?.currentInnings
  const batters = useMemo(
    () =>
      currentInnings
        ? Object.values(currentInnings.batters)
            .filter((batter) => !batter.dismissed)
            .slice(-2)
        : [],
    [currentInnings],
  )
  const bowlers = useMemo(
    () => (currentInnings ? Object.values(currentInnings.bowlers).slice(-1) : []),
    [currentInnings],
  )
  const recentBalls = balls.slice(-12).reverse()
  const extras = currentInnings
    ? currentInnings.extras_wides +
      currentInnings.extras_no_balls +
      currentInnings.extras_byes +
      currentInnings.extras_leg_byes +
      currentInnings.extras_penalty
    : 0

  if (loading)
    return (
      <div className="mx-auto max-w-[1280px] px-4 py-8">
        <div className="h-96 animate-pulse rounded-2xl border border-[#E2E8F0] bg-white" />
      </div>
    )
  if (error)
    return (
      <div className="mx-auto max-w-[1280px] px-4 py-8">
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-5 text-red-700">
          {error}
        </p>
      </div>
    )
  if (!match) return null

  return (
    <div className="mx-auto max-w-[1280px] px-4 py-5 sm:px-6 lg:py-8">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <StatusBadge tone={match.status === 'live' ? 'live' : 'neutral'}>
            {match.status === 'live' ? <Radio size={13} /> : null}
            {match.status === 'live' ? 'Live match' : 'Match complete'}
          </StatusBadge>
          <h1 className="mt-2 text-xl font-black sm:text-2xl">
            {match.homeTeam} <span className="font-medium text-[#94A3B8]">vs</span> {match.awayTeam}
          </h1>
        </div>
        <StatusBadge tone={status === 'connected' ? 'live' : 'warning'}>
          {status === 'connected' ? <Wifi size={13} /> : <WifiOff size={13} />}
          {status === 'connected'
            ? 'Connected'
            : status === 'connecting'
              ? 'Connecting'
              : 'Reconnecting'}
        </StatusBadge>
      </div>

      <Card className="overflow-hidden">
        <div className="grid gap-6 p-5 sm:p-7 lg:grid-cols-[1.15fr_1fr]">
          <div>
            <p className="text-sm font-bold text-[#64748B]">
              {currentInnings?.batting_team ?? 'Match'} · Innings{' '}
              {currentInnings?.innings_number ?? '-'}
            </p>
            <p className="mt-2 text-5xl font-black tracking-tight sm:text-6xl">
              {currentInnings?.runs ?? 0}
              <span className="text-[#94A3B8]">/{currentInnings?.wickets ?? 0}</span>
            </p>
            <div className="mt-4 grid grid-cols-3 gap-2">
              <div className="rounded-xl border border-[#E2E8F0] p-3">
                <p className="text-[11px] font-bold uppercase text-[#94A3B8]">Overs</p>
                <p className="mt-1 font-black">{currentInnings?.overs ?? '0.0'}</p>
              </div>
              <div className="rounded-xl border border-[#E2E8F0] p-3">
                <p className="text-[11px] font-bold uppercase text-[#94A3B8]">Run rate</p>
                <p className="mt-1 font-black">{(currentInnings?.runRate ?? 0).toFixed(2)}</p>
              </div>
              <div className="rounded-xl border border-[#E2E8F0] p-3">
                <p className="text-[11px] font-bold uppercase text-[#94A3B8]">Extras</p>
                <p className="mt-1 font-black">{extras}</p>
              </div>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-2xl bg-[#F8FAFC] p-4">
              <p className="text-xs font-black uppercase tracking-[0.12em] text-[#64748B]">
                At the crease
              </p>
              {batters.length ? (
                batters.map((batter) => (
                  <div
                    key={`${batter.name}-${batter.runs}-${batter.balls}`}
                    className="mt-3 flex items-end justify-between gap-2"
                  >
                    <p className="truncate text-sm font-bold">{batter.name}</p>
                    <p className="whitespace-nowrap text-sm font-black">
                      {batter.runs} <span className="text-xs text-[#94A3B8]">({batter.balls})</span>
                    </p>
                  </div>
                ))
              ) : (
                <p className="mt-3 text-sm text-[#94A3B8]">Waiting for batting data</p>
              )}
            </div>
            <div className="rounded-2xl bg-[#F8FAFC] p-4">
              <p className="text-xs font-black uppercase tracking-[0.12em] text-[#64748B]">
                Bowler
              </p>
              {bowlers.length ? (
                bowlers.map((bowler) => (
                  <div
                    key={`${bowler.name}-${bowler.wickets}-${bowler.runsConceded}`}
                    className="mt-3 flex items-end justify-between gap-2"
                  >
                    <p className="truncate text-sm font-bold">{bowler.name}</p>
                    <p className="whitespace-nowrap text-sm font-black">
                      {bowler.wickets}/{bowler.runsConceded}
                    </p>
                  </div>
                ))
              ) : (
                <p className="mt-3 text-sm text-[#94A3B8]">Waiting for bowling data</p>
              )}
            </div>
          </div>
        </div>
        <div className="border-t border-[#E2E8F0] px-5 py-4 sm:px-7">
          <div className="flex items-center justify-between">
            <p className="text-sm font-black">Recent deliveries</p>
            <p className="text-xs text-[#94A3B8]">Latest 12</p>
          </div>
          <div className="mt-3 flex gap-2 overflow-x-auto pb-1">
            {recentBalls.length ? (
              recentBalls.map((ball) => (
                <div
                  key={`${ball.id}-${ball.seq}`}
                  className="flex shrink-0 flex-col items-center gap-1"
                >
                  <DeliveryPill ball={ball} />
                  <span className="text-[10px] font-bold text-[#94A3B8]">
                    {ball.overNumber}.{ball.ballNumber}
                  </span>
                </div>
              ))
            ) : (
              <p className="text-sm text-[#94A3B8]">No deliveries yet.</p>
            )}
          </div>
        </div>
      </Card>

      <div className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="space-y-5">
          <Card className="p-5">
            <h2 className="text-base font-black">Ball-by-ball</h2>
            <div className="mt-4 space-y-2">
              {balls.length === 0 && (
                <p className="text-sm text-[#94A3B8]">Waiting for the first delivery.</p>
              )}
              {[...balls]
                .reverse()
                .slice(0, 20)
                .map((ball) => (
                  <article
                    key={`${ball.id}-${ball.seq}`}
                    className="grid grid-cols-[44px_minmax(0,1fr)] gap-3 rounded-xl border border-[#EDF2F7] p-3"
                  >
                    <DeliveryPill ball={ball} />
                    <div className="min-w-0">
                      <p className="text-sm">
                        <b>{ball.batter}</b>{' '}
                        <span className="text-[#64748B]">to {ball.bowler}</span>
                      </p>
                      <p className="mt-1 text-xs text-[#94A3B8]">
                        Over {ball.overNumber}.{ball.ballNumber} ·{' '}
                        {ball.deliveryType.replace('_', ' ')}
                      </p>
                      {commentary[ball.seq] ? (
                        <p className="mt-2 text-sm leading-5 text-[#2563EB]">
                          {commentary[ball.seq].text}
                        </p>
                      ) : (
                        <p className="mt-2 text-xs text-[#94A3B8]">AI commentary pending...</p>
                      )}
                    </div>
                  </article>
                ))}
            </div>
          </Card>
          <PredictionsPanel match={match} leaderboard={leaderboard} />
        </div>
        <div className="space-y-5">
          <AskMatchPanel matchId={match.id} />
          <ChatPanel matchId={match.id} incoming={chatEvents} onClearIncoming={clearChatEvents} />
        </div>
      </div>
    </div>
  )
}
