'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useApp } from '@/lib/store'
import { useEffect, useState } from 'react'
import SelectedKitsPanel from '@/components/SelectedKitsPanel'
import AIAssistPanel from '@/components/AIAssistPanel'
import AgentPalette from '@/components/AgentPalette'
import { useGlobalShortcut } from '@/lib/agent/useGlobalShortcut'

const AI_OPEN_KEY = 'kit_ai_panel_open'

const PAGE_ORDER = [
  '/explorer/projects',
  '/explorer/kit',
  '/explorer/project',
  '/explorer/lsf',
  '/explorer/run',
  '/explorer/monitor',
  '/explorer/reports',
]

const navItems = [
  {
    label: 'Projects',
    href: '/explorer/projects',
    icon: (
      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
          d="M3 7a2 2 0 012-2h3.586a1 1 0 01.707.293L11 7h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" />
      </svg>
    ),
  },
  {
    label: 'Kit',
    href: '/explorer/kit',
    icon: (
      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
          d="M19.428 15.428a2 2 0 00-1.022-.547l-2.387-.477a6 6 0 00-3.86.517l-.318.158a6 6 0 01-3.86.517L6.05 15.21a2 2 0 00-1.806.547M8 4h8l-1 1v5.172a2 2 0 00.586 1.414l5 5c1.26 1.26.367 3.414-1.415 3.414H4.828c-1.782 0-2.674-2.154-1.414-3.414l5-5A2 2 0 009 10.172V5L8 4z" />
      </svg>
    ),
  },
  {
    label: 'Project',
    href: '/explorer/project',
    icon: (
      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
          d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
      </svg>
    ),
  },
  {
    label: 'LSF',
    href: '/explorer/lsf',
    icon: (
      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
          d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
      </svg>
    ),
  },
  {
    label: 'Run',
    href: '/explorer/run',
    icon: (
      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
          d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z" />
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
          d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>
    ),
  },
  {
    label: 'Monitor',
    href: '/explorer/monitor',
    icon: (
      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
          d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
      </svg>
    ),
  },
  {
    label: 'Reports',
    href: '/explorer/reports',
    icon: (
      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
          d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
      </svg>
    ),
  },
]

export default function ExplorerLayout({ children }: { children: React.ReactNode }) {
  const { state, dispatch } = useApp()
  const pathname = usePathname()
  const router = useRouter()
  const [aiOpen, setAiOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  useGlobalShortcut(() => setPaletteOpen(o => !o))

  // Persist AI panel open state across navigation
  useEffect(() => {
    try {
      const saved = localStorage.getItem(AI_OPEN_KEY)
      if (saved === 'true') setAiOpen(true)
    } catch {}
  }, [])

  useEffect(() => {
    try { localStorage.setItem(AI_OPEN_KEY, String(aiOpen)) } catch {}
  }, [aiOpen])

  useEffect(() => {
    if (!state.token) router.replace('/login')
  }, [state.token, router])

  function logout() {
    dispatch({ type: 'LOGOUT' })
    router.push('/login')
  }

  if (!state.token) return null

  const initials = state.user
    ? `${state.user.first_name[0] ?? ''}${state.user.last_name[0] ?? ''}`.toUpperCase()
    : '?'

  return (
    <div className="flex h-screen overflow-hidden" style={{ backgroundColor: '#F1F5F9' }}>

      {/* ── Sidebar ────────────────────────────────────────────────────── */}
      <aside className="w-60 flex-shrink-0 flex flex-col" style={{ backgroundColor: '#0F172A' }}>

        {/* Logo */}
        <div className="px-5 pt-6 pb-5 border-b border-white/5">
          <div className="flex items-center gap-2.5 mb-0.5">
            <div className="w-8 h-8 rounded-lg bg-blue-600 flex items-center justify-center flex-shrink-0">
              <svg className="w-4.5 h-4.5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24" style={{ width: 18, height: 18 }}>
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                  d="M9 3H5a2 2 0 00-2 2v4m6-6h10a2 2 0 012 2v4M9 3v18m0 0h10a2 2 0 002-2V9M9 21H5a2 2 0 01-2-2V9m0 0h18" />
              </svg>
            </div>
            <div>
              <p className="text-white font-extrabold text-lg leading-none tracking-tight">Quest</p>
              <p className="text-blue-400 text-xs font-medium mt-0.5">Kit Explorer</p>
            </div>
          </div>
        </div>

        {/* Active project chip */}
        {state.projectName && (
          <div className="mx-4 mt-4">
            <div className="flex items-center gap-2 bg-blue-600/10 border border-blue-500/20 rounded-lg px-3 py-2">
              <div className="w-1.5 h-1.5 rounded-full bg-blue-400 flex-shrink-0" />
              <p className="text-xs text-blue-300 font-medium truncate" title={state.projectName}>
                {state.projectName}
              </p>
            </div>
          </div>
        )}

        {/* Nav */}
        <nav className="flex-1 px-3 pt-4 space-y-0.5">
          <p className="px-3 pb-2 text-xs font-semibold text-slate-500 uppercase tracking-widest">Navigation</p>
          {navItems.map(item => {
            const active = pathname === item.href
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-all duration-150 relative ${
                  active ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-400 hover:bg-white/5 hover:text-white'
                }`}
              >
                {active && <span className="absolute left-0 top-1/2 -translate-y-1/2 w-0.5 h-5 bg-blue-300 rounded-r-full" />}
                <span className={active ? 'text-white' : 'text-slate-500'}>{item.icon}</span>
                {item.label}
              </Link>
            )
          })}

          {/* AI Assistant toggle */}
          <div className="pt-2">
            <p className="px-3 pb-2 text-xs font-semibold text-slate-500 uppercase tracking-widest">Tools</p>
            <button
              onClick={() => setPaletteOpen(true)}
              className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-slate-400 hover:bg-white/5 hover:text-white transition-all duration-150"
            >
              <span className="text-slate-500">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                </svg>
              </span>
              Quick Command
              <kbd className="ml-auto text-[10px] text-slate-500 bg-white/5 border border-white/10 rounded px-1.5 py-0.5">⌘K</kbd>
            </button>
            <button
              onClick={() => setAiOpen(o => !o)}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-all duration-150 relative ${
                aiOpen
                  ? 'bg-violet-600 text-white shadow-sm'
                  : 'text-slate-400 hover:bg-white/5 hover:text-white'
              }`}
            >
              {aiOpen && <span className="absolute left-0 top-1/2 -translate-y-1/2 w-0.5 h-5 bg-violet-300 rounded-r-full" />}
              <span className={aiOpen ? 'text-white' : 'text-slate-500'}>
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                    d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
                </svg>
              </span>
              AI Assistant
              {aiOpen && (
                <span className="ml-auto w-1.5 h-1.5 rounded-full bg-violet-300" />
              )}
            </button>
            <Link
              href="/explorer/data"
              className={`flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-all duration-150 relative ${
                pathname === '/explorer/data'
                  ? 'bg-teal-600 text-white shadow-sm'
                  : 'text-slate-400 hover:bg-white/5 hover:text-white'
              }`}
            >
              {pathname === '/explorer/data' && (
                <span className="absolute left-0 top-1/2 -translate-y-1/2 w-0.5 h-5 bg-teal-300 rounded-r-full" />
              )}
              <span className={pathname === '/explorer/data' ? 'text-white' : 'text-slate-500'}>
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                    d="M4 7v10c0 2 1 3 3 3h10c2 0 3-1 3-3V7c0-2-1-3-3-3H7C5 4 4 5 4 7z" />
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                    d="M9 11h6M9 15h4" />
                </svg>
              </span>
              Data Explorer
            </Link>
            <Link
              href="/explorer/compare"
              className={`flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-all duration-150 relative ${
                pathname === '/explorer/compare'
                  ? 'bg-violet-600 text-white shadow-sm'
                  : 'text-slate-400 hover:bg-white/5 hover:text-white'
              }`}
            >
              {pathname === '/explorer/compare' && (
                <span className="absolute left-0 top-1/2 -translate-y-1/2 w-0.5 h-5 bg-violet-300 rounded-r-full" />
              )}
              <span className={pathname === '/explorer/compare' ? 'text-white' : 'text-slate-500'}>
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                    d="M9 19V6l12-3v13M9 19c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zm12-3c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zM9 10l12-3" />
                </svg>
              </span>
              Lib Compare
            </Link>
          </div>
        </nav>

        {/* User section */}
        <div className="mx-3 mb-4 border-t border-white/5 pt-4">
          <div className="flex items-center gap-3 px-2 py-2 rounded-lg hover:bg-white/5 transition-colors">
            <div
              className="w-9 h-9 rounded-full flex items-center justify-center text-white text-xs font-bold flex-shrink-0"
              style={{ background: 'linear-gradient(135deg, #2563EB, #7c3aed)' }}
            >
              {initials}
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-white text-sm font-medium leading-tight truncate">
                {state.user?.first_name} {state.user?.last_name}
              </p>
              <p className="text-slate-500 text-xs truncate mt-0.5">@{state.user?.knox_id}</p>
            </div>
          </div>
          <button
            onClick={logout}
            className="w-full mt-1 flex items-center gap-2 px-3 py-2 rounded-lg text-slate-500 hover:text-red-400 hover:bg-red-500/5 text-sm transition-all duration-150"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
            </svg>
            Log out
          </button>
        </div>
      </aside>

      {/* ── Main content ───────────────────────────────────────────────── */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <main className="flex-1 overflow-auto">{children}</main>

        {/* ── Page navigation footer ─────────────────────────────────── */}
        {(() => {
          const idx = PAGE_ORDER.indexOf(pathname)
          if (idx === -1) return null
          const prev = PAGE_ORDER[idx - 1] ?? null
          const next = PAGE_ORDER[idx + 1] ?? null
          const prevLabel = prev ? navItems.find(n => n.href === prev)?.label : null
          const nextLabel = next ? navItems.find(n => n.href === next)?.label : null
          return (
            <div className="flex-shrink-0 border-t border-slate-200 bg-white px-8 py-3 flex items-center justify-between">
              <div>
                {prev && (
                  <Link
                    href={prev}
                    className="flex items-center gap-2 text-sm font-medium text-slate-500 hover:text-slate-800 transition-colors"
                  >
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
                    </svg>
                    {prevLabel}
                  </Link>
                )}
              </div>
              <div>
                {next && (
                  <Link
                    href={next}
                    className="flex items-center gap-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 px-4 py-1.5 rounded-lg transition-colors"
                  >
                    {nextLabel}
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                    </svg>
                  </Link>
                )}
              </div>
            </div>
          )
        })()}
      </div>

      {/* ── Selected Kits panel ─────────────────────────────────────────── */}
      <SelectedKitsPanel />

      {/* ── AI Assistant panel (global, persists across all pages) ────────── */}
      {aiOpen && (
        <div
          className="flex-shrink-0 flex flex-col border-l border-slate-700/50 shadow-2xl"
          style={{ width: 380, backgroundColor: '#0F172A', position: 'sticky', top: 0, height: '100vh' }}
        >
          <AIAssistPanel onClose={() => setAiOpen(false)} />
        </div>
      )}

      {/* ── Cmd+K palette (modal) ──────────────────────────────────────── */}
      <AgentPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  )
}
