import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { api, setUnauthorizedHandler } from '../services/api'

interface User {
  id: string
  name: string
  email: string
  role: 'fan' | 'admin'
}

interface AuthResult {
  token: string
  user: User
}

interface AuthContextValue {
  user: User | null
  token: string | null
  login: (email: string, password: string) => Promise<void>
  signup: (name: string, email: string, password: string) => Promise<void>
  logout: () => void
}

const AuthContext = createContext<AuthContextValue | null>(null)

function readStoredAuth(): { token: string | null; user: User | null } {
  try {
    const token = sessionStorage.getItem('krikbuzz_token')
    const rawUser = sessionStorage.getItem('krikbuzz_user')
    return { token, user: rawUser ? (JSON.parse(rawUser) as User) : null }
  } catch {
    return { token: null, user: null }
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const initial = useMemo(() => readStoredAuth(), [])
  const [token, setToken] = useState(initial.token)
  const [user, setUser] = useState(initial.user)

  useEffect(() => {
    setUnauthorizedHandler(() => {
      sessionStorage.removeItem('krikbuzz_token')
      sessionStorage.removeItem('krikbuzz_user')
      setToken(null)
      setUser(null)
    })
  }, [])

  const save = (result: AuthResult) => {
    sessionStorage.setItem('krikbuzz_token', result.token)
    sessionStorage.setItem('krikbuzz_user', JSON.stringify(result.user))
    setToken(result.token)
    setUser(result.user)
  }

  const login = async (email: string, password: string) => {
    const { data } = await api.post<AuthResult>('/api/auth/login', { email, password })
    save(data)
  }

  const signup = async (name: string, email: string, password: string) => {
    const { data } = await api.post<AuthResult>('/api/auth/signup', {
      name,
      email,
      password,
    })
    save(data)
  }

  const logout = () => {
    sessionStorage.removeItem('krikbuzz_token')
    sessionStorage.removeItem('krikbuzz_user')
    setToken(null)
    setUser(null)
  }

  return (
    <AuthContext.Provider value={{ user, token, login, signup, logout }}>
      {children}
    </AuthContext.Provider>
  )
}

// Keep the hook beside its provider to make the auth API easy to reuse.
// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const context = useContext(AuthContext)
  if (!context) throw new Error('useAuth must be used within AuthProvider')
  return context
}
