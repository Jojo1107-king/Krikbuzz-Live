import { useEffect, useState } from 'react'
import { ArrowRight, CircleDot, Radio, TrendingUp } from 'lucide-react'
import { Link } from 'react-router-dom'
import { api, getErrorMessage } from '../services/api'
import type { Match } from '../types/match'
import { Button, Card, StatusBadge } from '../components/ui'

export function DashboardPage() {
  const [matches, setMatches] = useState<Match[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    api
      .get<{ matches: Match[] }>('/api/matches')
      .then(({ data }) => setMatches(data.matches))
      .catch((caught) => setError(getErrorMessage(caught, 'Live matches could not be loaded')))
      .finally(() => setLoading(false))
  }, [])

  const featured = matches.find((match) => match.id === 'demo') ?? matches[0]
  const innings = featured?.currentInnings
  const extras = innings
    ? innings.extras_wides +
      innings.extras_no_balls +
      innings.extras_byes +
      innings.extras_leg_byes +
      innings.extras_penalty
    : 0

  return (
    <div className="mx-auto max-w-[1280px] px-4 py-6 sm:px-6 lg:py-10">
      <section className="mb-6 overflow-hidden rounded-3xl bg-[#14243A] px-6 py-8 text-white sm:px-8 lg:px-10">
        <div className="grid items-center gap-6 lg:grid-cols-[1fr_280px]">
          <div>
            <StatusBadge tone="neutral">
              <CircleDot size={13} /> Live match centre
            </StatusBadge>
            <h1 className="mt-5 max-w-2xl text-3xl font-black tracking-tight sm:text-4xl lg:text-5xl">
              The match, one delivery at a time.
            </h1>
            <p className="mt-3 max-w-xl text-sm leading-6 text-slate-300 sm:text-base">
              Follow the live scoreboard, predict each over, join fan chat and ask questions
              grounded in the match data.
            </p>
          </div>
          {featured && (
            <div className="rounded-2xl border border-white/10 bg-white/10 p-4 backdrop-blur">
              <p className="text-xs font-bold uppercase tracking-[0.16em] text-slate-300">
                Featured
              </p>
              <p className="mt-2 font-black">{featured.homeTeam}</p>
              <p className="text-xs text-slate-400">vs {featured.awayTeam}</p>
              <Link
                to={`/match/${featured.id}`}
                className="mt-4 flex min-h-11 items-center justify-between rounded-xl bg-[#2563EB] px-4 text-sm font-bold"
              >
                Open match <ArrowRight size={17} />
              </Link>
            </div>
          )}
        </div>
      </section>

      {loading && (
        <div className="h-72 animate-pulse rounded-2xl border border-[#E2E8F0] bg-white" />
      )}
      {!loading && error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-5 text-red-700">
          {error}
        </div>
      )}
      {!loading && !error && !featured && (
        <Card className="p-10 text-center text-[#64748B]">
          No live matches are available right now.
        </Card>
      )}

      {featured && !loading && (
        <Card className="overflow-hidden">
          <div className="flex items-center justify-between border-b border-[#E2E8F0] px-5 py-4 sm:px-7">
            <StatusBadge>
              <Radio size={13} /> {featured.status === 'live' ? 'Live now' : 'Match complete'}
            </StatusBadge>
            <span className="text-xs font-semibold text-[#64748B]">
              Innings {innings?.innings_number ?? '-'}
            </span>
          </div>
          <div className="grid gap-8 p-5 sm:p-7 lg:grid-cols-[1fr_260px]">
            {innings ? (
              <div>
                <p className="text-sm font-bold text-[#64748B]">{innings.batting_team}</p>
                <div className="mt-2 flex flex-wrap items-end justify-between gap-4">
                  <p className="text-5xl font-black tracking-tight sm:text-6xl">
                    {innings.runs}
                    <span className="text-[#94A3B8]">/{innings.wickets}</span>
                  </p>
                  <p className="rounded-xl bg-[#F4F6F9] px-4 py-3 text-sm text-[#64748B]">
                    Overs <b className="ml-1 text-[#14243A]">{innings.overs}</b>
                  </p>
                </div>
                <div className="mt-6 h-2 overflow-hidden rounded-full bg-[#E2E8F0]">
                  <div
                    className="h-full rounded-full bg-[#16A34A]"
                    style={{
                      width: `${Math.min(100, (innings.legal_balls / (featured.oversPerInnings * 6)) * 100)}%`,
                    }}
                  />
                </div>
                <div className="mt-4 grid grid-cols-2 gap-3 sm:max-w-md">
                  <div className="rounded-xl border border-[#E2E8F0] p-3">
                    <p className="text-xs text-[#64748B]">Run rate</p>
                    <p className="mt-1 flex items-center gap-1 text-lg font-black">
                      <TrendingUp size={16} className="text-[#16A34A]" />
                      {innings.runRate.toFixed(2)}
                    </p>
                  </div>
                  <div className="rounded-xl border border-[#E2E8F0] p-3">
                    <p className="text-xs text-[#64748B]">Extras</p>
                    <p className="mt-1 text-lg font-black">{extras}</p>
                  </div>
                </div>
              </div>
            ) : (
              <p className="py-8 text-[#64748B]">The match is awaiting its first innings.</p>
            )}
            <div className="flex flex-col justify-between rounded-2xl bg-[#F8FAFC] p-5">
              <div>
                <p className="text-xs font-bold uppercase tracking-[0.14em] text-[#64748B]">
                  Match
                </p>
                <p className="mt-3 font-black">{featured.homeTeam}</p>
                <p className="mt-1 text-sm text-[#64748B]">vs {featured.awayTeam}</p>
              </div>
              <Link to={`/match/${featured.id}`} className="mt-6">
                <Button className="w-full">
                  Open Match Centre <ArrowRight size={17} />
                </Button>
              </Link>
            </div>
          </div>
        </Card>
      )}
    </div>
  )
}
