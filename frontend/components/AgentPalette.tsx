'use client'

import { useEffect, useRef, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { useApp } from '@/lib/store'
import { apiAgentTurn } from '@/lib/api'
import { applyActions } from '@/lib/agent/dispatcher'
import { buildAgentStatePayload } from '@/lib/agent/buildState'
import type { AgentAction } from '@/lib/agent/grammar'

// Cmd+K / Ctrl+K palette. Fast-tier only (palette never escalates to heavy).
// Streams a turn from the agent kernel, shows the streamed text + a list of
// proposed actions; user picks one to execute.

interface Props {
  open: boolean
  onClose: () => void
}

export default function AgentPalette({ open, onClose }: Props) {
  const { state, dispatch } = useApp()
  const pathname = usePathname()
  const router = useRouter()
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [reply, setReply] = useState('')
  const [actions, setActions] = useState<AgentAction[]>([])
  const [error, setError] = useState('')
  const [highlight, setHighlight] = useState(0)
  const [notice, setNotice] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const stateRef = useRef(state)
  stateRef.current = state

  const currentPage = pathname?.startsWith('/explorer/') ? pathname.replace('/explorer/', '') : ''

  // Reset and focus on open.
  useEffect(() => {
    if (open) {
      setInput(''); setReply(''); setActions([]); setError(''); setHighlight(0); setNotice('')
      setTimeout(() => inputRef.current?.focus(), 0)
    }
  }, [open])

  // Run the agent turn after a debounce.
  useEffect(() => {
    if (!open || !input.trim()) {
      setReply(''); setActions([]); setError('')
      return
    }
    const handle = setTimeout(() => { runTurn(input.trim()) }, 250)
    return () => clearTimeout(handle)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input, open])

  async function runTurn(text: string) {
    setStreaming(true)
    setReply('')
    setActions([])
    setError('')
    try {
      let collected: AgentAction[] = []
      let full = ''
      for await (const event of apiAgentTurn({
        user_message: text,
        page: currentPage,
        state: buildAgentStatePayload(stateRef.current),
        history: [],
        mode: 'palette',
      })) {
        if (event.kind === 'text') {
          full += event.text
          setReply(full)
        } else if (event.kind === 'actions') {
          collected = event.actions as unknown as AgentAction[]
        } else if (event.kind === 'error') {
          setError(event.error)
        }
      }
      setActions(collected.slice(0, 5))
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'palette error')
    } finally {
      setStreaming(false)
    }
  }

  async function execute(idx: number) {
    const action = actions[idx]
    if (!action) return
    onClose()
    setNotice('')
    await applyActions([action], {
      dispatch,
      getState: () => stateRef.current,
      navigate: (p: string) => router.push(p),
      notify: (msg: string) => setNotice(msg),
      notifyError: (msg: string) => setNotice(`Error: ${msg}`),
    })
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') { e.preventDefault(); onClose(); return }
    if (e.key === 'ArrowDown') { e.preventDefault(); setHighlight(h => Math.min(h + 1, Math.max(actions.length - 1, 0))); return }
    if (e.key === 'ArrowUp')   { e.preventDefault(); setHighlight(h => Math.max(h - 1, 0)); return }
    if (e.key === 'Enter') {
      e.preventDefault()
      if (actions.length > 0) execute(highlight)
    }
  }

  if (!open) {
    return notice ? (
      <div className="fixed bottom-4 right-4 z-50 bg-slate-900 border border-white/10 text-slate-200 text-xs px-3 py-2 rounded-lg shadow-lg">
        {notice}
      </div>
    ) : null
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-[15vh] bg-black/40" onClick={onClose}>
      <div
        className="w-full max-w-xl bg-slate-900 border border-white/10 rounded-xl shadow-2xl overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        {/* Input row */}
        <div className="flex items-center gap-2 px-4 py-3 border-b border-white/10">
          <svg className="w-4 h-4 text-slate-500 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
          </svg>
          <input
            ref={inputRef}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Ask or describe an action…"
            className="flex-1 bg-transparent text-slate-100 text-sm placeholder-slate-600 focus:outline-none"
          />
          {streaming && (
            <span className="w-3.5 h-3.5 border-2 border-violet-400 border-t-transparent rounded-full animate-spin flex-shrink-0" />
          )}
          <kbd className="text-[10px] text-slate-500 bg-white/5 border border-white/10 rounded px-1.5 py-0.5">Esc</kbd>
        </div>

        {/* Body */}
        <div className="px-4 py-3 max-h-[50vh] overflow-y-auto">
          {error && <p className="text-xs text-red-400">{error}</p>}

          {!error && reply && (
            <p className="text-xs text-slate-400 mb-3 whitespace-pre-wrap leading-relaxed">{reply}</p>
          )}

          {actions.length > 0 && (
            <ul className="space-y-1">
              {actions.map((a, i) => (
                <li
                  key={a.id ?? i}
                  onClick={() => execute(i)}
                  onMouseEnter={() => setHighlight(i)}
                  className={`flex items-start gap-3 px-3 py-2 rounded-md cursor-pointer transition-colors ${
                    i === highlight ? 'bg-violet-600/30 border border-violet-500/40' : 'hover:bg-white/5 border border-transparent'
                  }`}
                >
                  <span className="text-[10px] font-mono text-slate-500 flex-shrink-0 mt-0.5">{a.type}</span>
                  <span className="text-xs text-slate-200 flex-1">{a.description}</span>
                  {i === highlight && (
                    <kbd className="text-[10px] text-slate-300 bg-white/10 border border-white/10 rounded px-1.5 py-0.5 flex-shrink-0">↵</kbd>
                  )}
                </li>
              ))}
            </ul>
          )}

          {!streaming && !error && !reply && !input.trim() && (
            <p className="text-xs text-slate-600">
              Try: <span className="text-slate-400">"select all FLK kits"</span>,{' '}
              <span className="text-slate-400">"go to monitor"</span>,{' '}
              <span className="text-slate-400">"set tech to N3"</span>
            </p>
          )}

          {!streaming && !error && reply && actions.length === 0 && (
            <p className="text-[10px] text-slate-600 mt-1">No actions proposed. Open the AI panel for a longer answer.</p>
          )}
        </div>
      </div>
    </div>
  )
}
