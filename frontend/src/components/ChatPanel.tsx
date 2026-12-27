import { useEffect, useState, type FormEvent } from 'react'
import { Send } from 'lucide-react'
import { api, getErrorMessage } from '../services/api'
import { useAuth } from '../context/AuthContext'
import type { ChatEvent } from '../types/match'
import { Card } from './ui'

interface ChatMessage {
  id: string
  matchId: string
  userId: string
  name: string
  text: string
  createdAt: string
}

export function ChatPanel({
  matchId,
  incoming,
}: {
  matchId: string
  incoming: ChatEvent[]
  onClearIncoming: () => void
}) {
  const { token, user } = useAuth()
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [sending, setSending] = useState(false)

  useEffect(() => {
    api
      .get<{ messages: ChatMessage[] }>(`/api/matches/${matchId}/chat?limit=30`)
      .then(({ data }) => setMessages(data.messages))
      .catch((caught) => setError(getErrorMessage(caught, 'Chat history could not be loaded')))
      .finally(() => setLoading(false))
  }, [matchId])

  const visibleMessages = (() => {
    const ids = new Set(messages.map((item) => item.id))
    return [
      ...messages,
      ...incoming
        .filter((event) => !ids.has(event.message.id))
        .map((event) => ({
          id: event.message.id,
          matchId: event.matchId,
          userId: event.message.userId,
          name: event.message.name,
          text: event.message.text,
          createdAt: event.message.createdAt,
        })),
    ]
  })()

  const send = async (event: FormEvent) => {
    event.preventDefault()
    if (!token || !text.trim()) return
    setSending(true)
    setError('')
    try {
      await api.post<{ message: ChatMessage }>(
        `/api/matches/${matchId}/chat`,
        { text },
        { headers: { Authorization: `Bearer ${token}` } },
      )
      setText('')
    } catch (caught) {
      setError(getErrorMessage(caught))
    } finally {
      setSending(false)
    }
  }

  return (
    <Card className="flex h-[520px] flex-col overflow-hidden">
      <div className="border-b border-[#E2E8F0] px-5 py-4">
        <h2 className="font-black">Fan chat</h2>
        <p className="mt-1 text-xs text-[#94A3B8]">Live conversation for this match</p>
      </div>
      <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4" aria-live="polite">
        {loading && <p className="text-sm text-[#94A3B8]">Loading chat history...</p>}
        {!loading && visibleMessages.length === 0 && (
          <p className="rounded-xl bg-[#F8FAFC] p-4 text-sm text-[#94A3B8]">
            No accepted messages yet.
          </p>
        )}
        {visibleMessages.map((message) => {
          const own = message.userId === user?.id
          return (
            <div key={message.id} className={`max-w-[88%] ${own ? 'ml-auto' : ''}`}>
              {!own && <p className="mb-1 text-xs font-bold text-[#64748B]">{message.name}</p>}
              <div
                className={`rounded-2xl px-3 py-2.5 text-sm ${
                  own
                    ? 'rounded-br-md bg-[#2563EB] text-white'
                    : 'rounded-bl-md border border-[#E2E8F0] bg-[#F8FAFC] text-[#14243A]'
                }`}
              >
                {message.text}
              </div>
            </div>
          )
        })}
      </div>
      {error && (
        <p
          role="alert"
          className="mx-3 mb-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
        >
          {error}
        </p>
      )}
      <form onSubmit={send} className="flex gap-2 border-t border-[#E2E8F0] p-3">
        <label className="sr-only" htmlFor="chat-message">
          Chat message
        </label>
        <input
          id="chat-message"
          value={text}
          maxLength={500}
          onChange={(event) => setText(event.target.value)}
          placeholder={token ? 'Write a message...' : 'Log in to chat'}
          disabled={!token || sending}
          className="min-w-0 flex-1 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-sm outline-none focus:border-[#2563EB] disabled:opacity-60"
        />
        <button
          disabled={!token || sending || !text.trim()}
          aria-label="Send chat message"
          className="grid size-10 place-items-center rounded-xl bg-[#2563EB] text-white disabled:opacity-50"
        >
          <Send size={17} />
        </button>
      </form>
    </Card>
  )
}
