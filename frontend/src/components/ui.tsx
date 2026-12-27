import type { ButtonHTMLAttributes, ReactNode } from 'react'

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <section
      className={`rounded-2xl border border-[#E2E8F0] bg-white shadow-[0_8px_24px_rgba(15,23,42,0.05)] ${className}`}
    >
      {children}
    </section>
  )
}

export function Button({
  className = '',
  variant = 'primary',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'accent'
}) {
  const variants = {
    primary: 'bg-[#2563EB] text-white hover:bg-[#1D4ED8]',
    secondary: 'border border-[#E2E8F0] bg-white text-[#14243A] hover:bg-[#F4F6F9]',
    accent: 'bg-[#F97316] text-white hover:bg-[#EA580C]',
  }
  return (
    <button
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-sm font-bold transition disabled:cursor-not-allowed disabled:opacity-50 ${variants[variant]} ${className}`}
      {...props}
    />
  )
}

export function StatusBadge({
  children,
  tone = 'live',
}: {
  children: ReactNode
  tone?: 'live' | 'neutral' | 'warning'
}) {
  const tones = {
    live: 'border-[#BBF7D0] bg-[#F0FDF4] text-[#16A34A]',
    neutral: 'border-[#DBEAFE] bg-[#EFF6FF] text-[#2563EB]',
    warning: 'border-[#FED7AA] bg-[#FFF7ED] text-[#C2410C]',
  }
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-bold ${tones[tone]}`}
    >
      {children}
    </span>
  )
}
