import { useState, type FormEvent } from 'react'
import { Sparkles } from 'lucide-react'
import { api, getErrorMessage } from '../services/api'
import { useAuth } from '../context/AuthContext'
import { Button, Card } from './ui'

export function AskMatchPanel({ matchId }: { matchId: string }) {
  const { token } = useAuth()
  const [question, setQuestion] = useState('')
  const [conversation, setConversation] = useState<Array<{ question: string; answer: string }>>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const suggested = ['What is the current score?', 'Who is currently batting?', 'Who is bowling?']

  const ask = async (event: FormEvent) => {
    event.preventDefault()
    if (!token || !question.trim()) return
    setLoading(true)
    setError('')
    try {
      const { data } = await api.post<{ answer: string }>(
        `/api/matches/${matchId}/ask`,
        { question },
        { headers: { Authorization: `Bearer ${token}` } },
      )
      setConversation((current) => [...current, { question, answer: data.answer }])
      setQuestion('')
    } catch (caught) {
      setError(getErrorMessage(caught))
    } finally {
      setLoading(false)
    }
  }

  return (
    <Card className="p-5">
      <div className="flex items-center gap-2">
        <span className="grid size-9 place-items-center rounded-xl bg-[#FFF7ED] text-[#F97316]">
          <Sparkles size={18} />
        </span>
        <div>
          <h2 className="font-black">Ask the Match</h2>
          <p className="text-xs text-[#94A3B8]">Answers grounded in persisted match data</p>
        </div>
      </div>
      {conversation.length === 0 && (
        <div className="mt-4 flex flex-wrap gap-2">
          {suggested.map((item) => (
            <button
              key={item}
              type="button"
              disabled={!token || loading}
              onClick={() => setQuestion(item)}
              className="rounded-full border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs font-bold text-[#475569] hover:border-[#BFDBFE] hover:text-[#2563EB] disabled:opacity-50"
            >
              {item}
            </button>
          ))}
        </div>
      )}
      <div className="mt-4 max-h-64 space-y-3 overflow-y-auto" aria-live="polite">
        {conversation.map((item, index) => (
          <div key={`${item.question}-${index}`} className="space-y-2">
            <p className="ml-auto max-w-[88%] rounded-2xl rounded-br-md bg-[#2563EB] px-3 py-2 text-sm font-bold text-white">
              {item.question}
            </p>
            <p className="max-w-[92%] rounded-2xl rounded-bl-md border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2.5 text-sm leading-6 text-[#14243A]">
              {item.answer}
            </p>
          </div>
        ))}
        {loading && (
          <p className="flex items-center gap-2 text-sm text-[#2563EB]">
            <span className="size-2 animate-pulse rounded-full bg-[#2563EB]" />
            Checking the match record...
          </p>
        )}
      </div>
      {error && (
        <p
          role="alert"
          className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
        >
          {error}
        </p>
      )}
      <form onSubmit={ask} className="mt-4 flex gap-2">
        <label className="sr-only" htmlFor="ask-question">
          Ask about this match
        </label>
        <input
          id="ask-question"
          value={question}
          maxLength={500}
          onChange={(event) => setQuestion(event.target.value)}
          disabled={!token || loading}
          placeholder={token ? 'Ask a match question...' : 'Log in to ask'}
          className="min-w-0 flex-1 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-sm outline-none focus:border-[#2563EB] disabled:opacity-60"
        />
        <Button
          type="submit"
          disabled={!token || loading || !question.trim()}
          className="min-h-10 px-3"
        >
          Ask
        </Button>
      </form>
    </Card>
  )
}
