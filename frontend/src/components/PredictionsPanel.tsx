import { useEffect, useState, type FormEvent } from 'react'
import { LockKeyhole, Trophy, CheckCircle2 } from 'lucide-react'
import { api, getErrorMessage } from '../services/api'
import { useAuth } from '../context/AuthContext'
import type { LeaderboardEntry, Match } from '../types/match'
import { Button, Card, StatusBadge } from './ui'

export function PredictionsPanel({
  match,
  leaderboard,
}: {
  match: Match
  leaderboard: LeaderboardEntry[]
}) {
  const { token, user } = useAuth()
  const [bucket, setBucket] = useState('0-5')
  const [rows, setRows] = useState<LeaderboardEntry[]>([])
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    api
      .get<{ leaderboard: LeaderboardEntry[] }>(`/api/matches/${match.id}/leaderboard`)
      .then(({ data }) => setRows(data.leaderboard))
      .catch(() => {})
  }, [match.id])

  const innings = match.currentInnings
  const nextOver = innings ? Math.floor(innings.legal_balls / 6) + 1 : 1
  const renderedRows = leaderboard.length > 0 ? leaderboard : rows

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!token || !innings) return
    setSubmitting(true)
    setError('')
    setMessage('')
    try {
      await api.post(
        `/api/matches/${match.id}/predictions`,
        { innings: innings.innings_number, over: nextOver, bucket },
        { headers: { Authorization: `Bearer ${token}` } },
      )
      setMessage(`Prediction submitted for over ${nextOver}.`)
    } catch (caught) {
      setError(getErrorMessage(caught))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <section className="grid gap-4 xl:grid-cols-[1fr_1.15fr]">
      <Card className="p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-black">Predict the over</h2>
            <p className="mt-1 text-sm text-[#64748B]">
              Innings {innings?.innings_number ?? '-'} · Over {nextOver}
            </p>
          </div>
          <StatusBadge tone={innings ? 'neutral' : 'warning'}>
            <LockKeyhole size={13} /> {innings ? 'Open' : 'Locked'}
          </StatusBadge>
        </div>
        <form onSubmit={submit} className="mt-5">
          <fieldset>
            <legend className="sr-only">Runs in the next over</legend>
            <div className="grid grid-cols-3 gap-2">
              {['0-5', '6-10', '11+'].map((option) => (
                <label
                  key={option}
                  className={`cursor-pointer rounded-xl border px-2 py-3 text-center text-sm font-black transition ${
                    bucket === option
                      ? 'border-[#2563EB] bg-[#2563EB] text-white'
                      : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#475569] hover:border-[#BFDBFE]'
                  }`}
                >
                  <input
                    className="sr-only"
                    type="radio"
                    name="bucket"
                    value={option}
                    checked={bucket === option}
                    onChange={() => setBucket(option)}
                  />
                  {option}
                </label>
              ))}
            </div>
          </fieldset>
          {error && (
            <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </p>
          )}
          {message && (
            <p
              role="status"
              className="mt-3 flex items-center gap-2 rounded-lg bg-[#F0FDF4] px-3 py-2 text-sm text-[#15803D]"
            >
              <CheckCircle2 size={15} /> {message}
            </p>
          )}
          <Button type="submit" disabled={!token || !innings || submitting} className="mt-4 w-full">
            {!token ? 'Log in to predict' : submitting ? 'Submitting...' : 'Submit prediction'}
          </Button>
        </form>
      </Card>

      <Card className="p-5">
        <div className="flex items-center gap-2">
          <Trophy size={18} className="text-[#F97316]" />
          <h2 className="font-black">Leaderboard</h2>
        </div>
        {renderedRows.length === 0 ? (
          <p className="mt-5 rounded-xl bg-[#F8FAFC] p-4 text-sm text-[#94A3B8]">
            Rankings will appear when prediction points are awarded.
          </p>
        ) : (
          <div className="mt-4 space-y-2">
            {renderedRows.slice(0, 8).map((row) => (
              <div
                key={row.userId}
                className={`grid grid-cols-[32px_minmax(0,1fr)_auto] items-center rounded-xl border px-3 py-2.5 ${
                  row.userId === user?.id
                    ? 'border-[#BFDBFE] bg-[#EFF6FF]'
                    : 'border-[#EDF2F7] bg-white'
                }`}
              >
                <span className="font-black text-[#94A3B8]">{row.rank}</span>
                <span className="truncate text-sm font-bold">
                  {row.name}
                  {row.userId === user?.id && (
                    <span className="ml-2 text-xs font-bold text-[#2563EB]">You</span>
                  )}
                </span>
                <span className="text-sm font-black text-[#2563EB]">{row.totalPoints} pts</span>
              </div>
            ))}
          </div>
        )}
      </Card>
    </section>
  )
}
