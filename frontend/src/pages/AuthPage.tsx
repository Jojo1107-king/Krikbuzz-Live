import { useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { ArrowRight, Eye, EyeOff, LockKeyhole, UserRound } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { getErrorMessage } from '../services/api'
import { Button, Card } from '../components/ui'

export function AuthPage() {
  const location = useLocation()
  const isSignup = location.pathname === '/signup'
  const navigate = useNavigate()
  const { login, signup } = useAuth()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError('')
    setSubmitting(true)
    try {
      if (isSignup) await signup(name, email, password)
      else await login(email, password)
      navigate('/match/demo')
    } catch (caught) {
      setError(getErrorMessage(caught))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="mx-auto grid min-h-[calc(100vh-64px)] max-w-[1080px] items-center gap-10 px-4 py-10 lg:grid-cols-[1fr_420px]">
      <div className="hidden rounded-3xl bg-[#14243A] p-10 text-white lg:block">
        <p className="text-xs font-black uppercase tracking-[0.18em] text-[#93C5FD]">
          Matchday, simplified
        </p>
        <h1 className="mt-5 max-w-md text-4xl font-black leading-tight">
          Follow every ball. Join every moment.
        </h1>
        <p className="mt-4 max-w-md text-sm leading-6 text-slate-300">
          Live scoring, over predictions, fan chat and grounded match questions in one premium
          cricket experience.
        </p>
      </div>
      <Card className="mx-auto w-full max-w-md p-6 sm:p-8">
        <div className="mb-6 grid size-12 place-items-center rounded-xl bg-[#DBEAFE] text-[#2563EB]">
          {isSignup ? <UserRound /> : <LockKeyhole />}
        </div>
        <h2 className="text-2xl font-black">
          {isSignup ? 'Create your fan account' : 'Welcome back'}
        </h2>
        <p className="mt-2 text-sm text-[#64748B]">
          {isSignup
            ? 'Join predictions, chat and Ask the Match.'
            : 'Sign in to take part in the live match.'}
        </p>
        <form onSubmit={submit} className="mt-6">
          {isSignup && (
            <label className="block text-sm font-bold">
              Name
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                minLength={2}
                maxLength={100}
                required
                className="mt-2 h-12 w-full rounded-xl border border-[#E2E8F0] bg-white px-3 outline-none transition focus:border-[#2563EB]"
              />
            </label>
          )}
          <label className={`${isSignup ? 'mt-4' : ''} block text-sm font-bold`}>
            Email
            <input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
              className="mt-2 h-12 w-full rounded-xl border border-[#E2E8F0] bg-white px-3 outline-none transition focus:border-[#2563EB]"
            />
          </label>
          <div className="mt-4">
            <label htmlFor="auth-password" className="block text-sm font-bold">
              Password
            </label>
            <span className="relative mt-2 block">
              <input
                id="auth-password"
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                minLength={8}
                maxLength={128}
                required
                className="h-12 w-full rounded-xl border border-[#E2E8F0] bg-white px-3 pr-12 outline-none transition focus:border-[#2563EB]"
              />
              <button
                type="button"
                onClick={() => setShowPassword((value) => !value)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-2 top-1/2 grid size-9 -translate-y-1/2 place-items-center rounded-lg text-[#64748B] hover:bg-[#F4F6F9]"
              >
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </span>
          </div>
          {error && (
            <p
              role="alert"
              className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
            >
              {error}
            </p>
          )}
          <Button type="submit" disabled={submitting} className="mt-6 w-full">
            {submitting ? 'Please wait...' : isSignup ? 'Create account' : 'Log in'}
            <ArrowRight size={17} />
          </Button>
        </form>
        <p className="mt-5 text-center text-sm text-[#64748B]">
          {isSignup ? 'Already a fan?' : 'New to Krikbuzz?'}{' '}
          <Link className="font-bold text-[#2563EB]" to={isSignup ? '/login' : '/signup'}>
            {isSignup ? 'Log in' : 'Create account'}
          </Link>
        </p>
      </Card>
    </div>
  )
}
