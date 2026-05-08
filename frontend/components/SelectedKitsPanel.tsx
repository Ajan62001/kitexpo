'use client'

import { useApp, SelectedKit } from '@/lib/store'
import { useState } from 'react'

export default function SelectedKitsPanel() {
  const { state, dispatch } = useApp()
  const [open, setOpen] = useState(true)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})

  const kits = state.selectedKits

  // Group selected kits by type, preserving kit objects
  const grouped: Record<string, SelectedKit[]> = {}
  for (const k of kits) {
    if (!grouped[k.type]) grouped[k.type] = []
    grouped[k.type].push(k)
  }

  function toggleType(type: string) {
    setCollapsed(prev => ({ ...prev, [type]: !prev[type] }))
  }

  function deselect(kit: SelectedKit) {
    dispatch({ type: 'TOGGLE_KIT', payload: kit })
  }

  // ── Collapsed tab ──────────────────────────────────────────────────
  if (!open) {
    return (
      <div className="w-9 flex-shrink-0 flex flex-col items-center pt-5 gap-3" style={{ backgroundColor: '#0F172A' }}>
        <button onClick={() => setOpen(true)} className="text-slate-500 hover:text-white transition-colors" title="Open Selected Kits panel">
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
          </svg>
        </button>
        {kits.length > 0 && (
          <span className="w-5 h-5 rounded-full bg-blue-600 text-white text-xs font-bold flex items-center justify-center" title={`${kits.length} kit${kits.length !== 1 ? 's' : ''} selected`}>
            {kits.length > 9 ? '9+' : kits.length}
          </span>
        )}
        <span className="text-slate-600 text-xs font-medium select-none mt-1" style={{ writingMode: 'vertical-rl', transform: 'rotate(180deg)' }}>
          Selected Kits
        </span>
      </div>
    )
  }

  // ── Open panel ─────────────────────────────────────────────────────
  return (
    <aside className="w-80 flex-shrink-0 flex flex-col" style={{ backgroundColor: '#0F172A', minHeight: '100vh' }}>

      {/* Header */}
      <div className="flex items-center justify-between px-4 py-4 border-b border-white/5 flex-shrink-0">
        <div className="flex items-center gap-2">
          <span className="text-white font-semibold text-sm">Selected Kits</span>
          {kits.length > 0 && (
            <span className="bg-blue-600 text-white text-xs font-bold px-2 py-0.5 rounded-full min-w-[1.25rem] text-center">
              {kits.length}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {kits.length > 0 && (
            <button
              onClick={() => dispatch({ type: 'CLEAR_KITS' })}
              className="text-xs text-slate-500 hover:text-red-400 font-medium transition-colors px-1.5 py-0.5 rounded hover:bg-red-500/10"
            >
              Clear all
            </button>
          )}
          <button
            onClick={() => setOpen(false)}
            className="w-6 h-6 flex items-center justify-center text-slate-500 hover:text-white transition-colors rounded hover:bg-white/10"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </button>
        </div>
      </div>

      {/* Global flows & views summary */}
      {kits.length > 0 && (state.selectedQaFlows.length > 0 || state.selectedViews.length > 0) && (
        <div className="px-4 py-2.5 border-b border-white/5 space-y-1.5 flex-shrink-0">
          {state.selectedQaFlows.length > 0 && (
            <div className="flex items-start gap-2">
              <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-widest w-10 flex-shrink-0 pt-0.5">Flows</span>
              <div className="flex flex-wrap gap-1">
                {state.selectedQaFlows.map(f => (
                  <span key={f} className="text-[10px] bg-blue-500/10 border border-blue-500/20 text-blue-400 px-1.5 py-0.5 rounded font-mono">
                    {f}
                  </span>
                ))}
              </div>
            </div>
          )}
          {state.selectedViews.length > 0 && (
            <div className="flex items-start gap-2">
              <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-widest w-10 flex-shrink-0 pt-0.5">Views</span>
              <div className="flex flex-wrap gap-1">
                {state.selectedViews.map(v => (
                  <span key={v} className="text-[10px] bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 px-1.5 py-0.5 rounded font-mono">
                    {v}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tree */}
      <div className="flex-1 overflow-y-auto py-2">
        {Object.keys(grouped).length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center px-4">
            <div className="w-10 h-10 rounded-xl bg-white/5 flex items-center justify-center mb-3">
              <svg className="w-5 h-5 text-slate-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5}
                  d="M19.428 15.428a2 2 0 00-1.022-.547l-2.387-.477a6 6 0 00-3.86.517l-.318.158a6 6 0 01-3.86.517L6.05 15.21a2 2 0 00-1.806.547M8 4h8l-1 1v5.172a2 2 0 00.586 1.414l5 5c1.26 1.26.367 3.414-1.415 3.414H4.828c-1.782 0-2.674-2.154-1.414-3.414l5-5A2 2 0 009 10.172V5L8 4z" />
              </svg>
            </div>
            <p className="text-slate-600 text-xs">No kits selected</p>
            <p className="text-slate-700 text-xs mt-0.5">Select kits from the Kit page</p>
          </div>
        ) : (
          <div className="space-y-0.5">
            {Object.entries(grouped).map(([type, typeKits]) => {
              const isCollapsed = collapsed[type]
              return (
                <div key={type}>
                  {/* Type group row */}
                  <button
                    onClick={() => toggleType(type)}
                    className="w-full flex items-center gap-2 px-3 py-1.5 hover:bg-white/5 transition-colors text-left group"
                  >
                    <svg
                      className={`w-3 h-3 text-slate-500 flex-shrink-0 transition-transform ${isCollapsed ? '-rotate-90' : ''}`}
                      fill="none" stroke="currentColor" viewBox="0 0 24 24"
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                    </svg>
                    <span className="text-blue-400 text-xs font-bold uppercase tracking-widest">{type}</span>
                    <span className="ml-auto text-[10px] text-slate-600 font-medium">{typeKits.length}</span>
                  </button>

                  {/* Kit children */}
                  {!isCollapsed && (
                    <div className="ml-4 border-l border-white/8">
                      {typeKits.map((kit, idx) => {
                        const isLast = idx === typeKits.length - 1
                        const hasPerKitFlows = kit.selected_flows.length > 0
                        return (
                          <div key={kit.name} className="relative">
                            {/* Tree connector */}
                            <div className="absolute left-0 top-2.5 w-3 h-px bg-white/10" />

                            {/* Kit row */}
                            <div className="ml-3 flex items-start gap-1.5 py-1 pr-2 rounded-r-lg hover:bg-white/5 transition-colors group/kit">
                              <div className="flex-1 min-w-0">
                                <span className="text-slate-300 text-[11px] font-mono leading-tight break-all group-hover/kit:text-white transition-colors">
                                  {kit.name}
                                </span>
                                {/* Per-kit flow tags */}
                                {hasPerKitFlows && (
                                  <div className="flex flex-wrap gap-1 mt-1 ml-0.5">
                                    {kit.selected_flows.map(f => (
                                      <span key={f} className="text-[9px] bg-violet-500/10 border border-violet-500/20 text-violet-400 px-1 py-0.5 rounded font-mono">
                                        {f}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </div>
                              <button
                                onClick={() => deselect(kit)}
                                className="opacity-0 group-hover/kit:opacity-100 flex-shrink-0 w-4 h-4 flex items-center justify-center text-slate-600 hover:text-red-400 transition-all mt-0.5"
                                title={`Remove ${kit.name}`}
                              >
                                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                                </svg>
                              </button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Footer */}
      {kits.length > 0 && (
        <div className="px-4 py-3 border-t border-white/5 flex-shrink-0">
          <div className="flex items-center justify-between">
            <span className="text-slate-500 text-xs">
              {kits.length} kit{kits.length !== 1 ? 's' : ''} · {Object.keys(grouped).length} type{Object.keys(grouped).length !== 1 ? 's' : ''}
            </span>
            {state.selectedQaFlows.length > 0 && (
              <span className="text-slate-600 text-xs">{state.selectedQaFlows.length} flows</span>
            )}
          </div>
        </div>
      )}
    </aside>
  )
}
