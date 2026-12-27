import { Link, Outlet } from 'react-router-dom'
import { LogIn, LogOut } from 'lucide-react'
import { Brand } from '../components/Brand'
import { useAuth } from '../context/AuthContext'

export function AppLayout() {
  const { user, logout } = useAuth()
  return (
    <div className="min-h-screen bg-[#F4F6F9] text-[#14243A]">
      <header className="sticky top-0 z-40 border-b border-[#E2E8F0] bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-[1280px] items-center justify-between px-4 sm:px-6">
          <Brand />
          <nav className="hidden items-center gap-6 text-sm font-semibold text-[#64748B] md:flex">
            <Link className="transition hover:text-[#14243A]" to="/">
              Matches
            </Link>
            <Link className="transition hover:text-[#14243A]" to="/match/demo">
              Live centre
            </Link>
          </nav>
          {user ? (
            <button
              type="button"
              onClick={logout}
              aria-label="Log out"
              className="flex items-center gap-2 rounded-lg border border-[#E2E8F0] px-3 py-2 text-sm font-bold text-[#14243A] hover:bg-[#F4F6F9]"
            >
              <LogOut size={16} />
              <span className="hidden sm:inline">{user.name}</span>
            </button>
          ) : (
            <Link
              to="/login"
              className="flex items-center gap-2 rounded-lg bg-[#2563EB] px-3 py-2 text-sm font-black text-white shadow-sm transition hover:bg-[#1D4ED8]"
            >
              <LogIn size={16} /> Login
            </Link>
          )}
        </div>
      </header>
      <main>
        <Outlet />
      </main>
    </div>
  )
}
