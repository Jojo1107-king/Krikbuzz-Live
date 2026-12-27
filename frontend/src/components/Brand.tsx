import { Activity } from 'lucide-react'
import { Link } from 'react-router-dom'

export function Brand() {
  return (
    <Link to="/" className="flex items-center gap-2 text-white" aria-label="Krikbuzz Live home">
      <span className="grid size-9 place-items-center rounded-xl bg-[#2563EB] text-white shadow-sm">
        <Activity size={20} strokeWidth={2.5} />
      </span>
      <span className="text-lg font-black tracking-tight text-[#14243A]">
        KRIKBUZZ <span className="text-[#2563EB]">LIVE</span>
      </span>
    </Link>
  )
}
