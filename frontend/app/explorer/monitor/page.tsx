'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { useApp } from '@/lib/store'
import { apiListRuns, apiRefreshRun, apiPatchRunStatus, apiDeleteRun, apiCreateRun, apiAiStatus, apiChatStream } from '@/lib/api'

type Status = 'pending' | 'running' | 'done' | 'failed' | 'unknown'
type StatusData = Record<string, Record<string, Status>>
type KitsFlows = Record<string, string[]>

interface Run {
  id: number
  run_job_path: string
  kits_flows: KitsFlows
  status_data: StatusData
  created_at: string
  updated_at: string
}

interface ChatMsg {
  role: 'user' | 'assistant'
  content: string
  streaming?: boolean
}

const STATUS_STYLES: Record<Status, string> = {
  pending:  'bg-gray-50 text-gray-400 border-gray-200 hover:bg-gray-100',
  running:  'bg-blue-50 text-blue-600 border-blue-200 hover:bg-blue-100',
  done:     'bg-emerald-50 text-emerald-600 border-emerald-200 hover:bg-emerald-100',
  failed:   'bg-red-50 text-red-500 border-red-200 hover:bg-red-100',
  unknown:  'bg-yellow-50 text-yellow-500 border-yellow-200 hover:bg-yellow-100',
}

const STATUS_ICON: Record<Status, string> = {
  pending: '○', running: '↻', done: '✓', failed: '✗', unknown: '?',
}

const STATUS_LABEL: Record<Status, string> = {
  pending: 'Pending', running: 'Running', done: 'Done', failed: 'Failed', unknown: 'Unknown',
}

const CYCLE: Status[] = ['pending', 'running', 'done', 'failed']

function countByStatus(sd: StatusData) {
  const c: Record<string, number> = { pending: 0, running: 0, done: 0, failed: 0, unknown: 0 }
  for (const flows of Object.values(sd))
    for (const s of Object.values(flows))
      c[s] = (c[s] ?? 0) + 1
  return c
}

function fmt(iso: string) {
  try { return new Date(iso).toLocaleString() } catch { return iso }
}

function timeAgo(iso: string) {
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  return `${Math.floor(h / 24)}d ago`
}

// ── Status cell with popover picker ──────────────────────────────────────────

function StatusCell({ status, onPick, updating }: { status: Status; onPick: (s: Status) => void; updating: boolean }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [])

  return (
    <div ref={ref} className="relative flex items-center justify-center">
      <button
        onClick={() => setOpen(o => !o)}
        disabled={updating}
        title={`${STATUS_LABEL[status]} — click to change`}
        className={`w-9 h-7 flex items-center justify-center text-xs font-bold rounded border transition-all ${STATUS_STYLES[status]} ${updating ? 'opacity-40 cursor-wait' : 'cursor-pointer'}`}
      >
        {updating
          ? <span className="w-3 h-3 border-2 border-current border-t-transparent rounded-full animate-spin" />
          : STATUS_ICON[status]}
      </button>
      {open && (
        <div className="absolute top-full mt-1 left-1/2 -translate-x-1/2 z-50 bg-white border border-gray-200 rounded-lg shadow-lg overflow-hidden min-w-[110px]">
          {CYCLE.map(s => (
            <button key={s} onClick={() => { onPick(s); setOpen(false) }}
              className={`w-full flex items-center gap-2 px-3 py-1.5 text-xs font-medium hover:bg-gray-50 transition-colors ${s === status ? 'bg-gray-50 font-bold' : ''}`}>
              <span className={`w-5 h-5 flex items-center justify-center rounded border text-xs ${STATUS_STYLES[s]}`}>{STATUS_ICON[s]}</span>
              {STATUS_LABEL[s]}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// ── AI Chat panel ────────────────────────────────────────────────────────────

const QUICK_PROMPTS = [
  { label: 'Summarize status', prompt: 'Give me a concise summary of the current run status.' },
  { label: 'Why are things failing?', prompt: 'Analyse the failed items and explain the most likely causes.' },
  { label: 'What should I do next?', prompt: 'Based on the current state, what are the recommended next steps?' },
  { label: 'Completion estimate', prompt: 'Based on what is running and pending, estimate when this run will finish.' },
]

function ChatPanel({ runId, onClose }: { runId: number; onClose: () => void }) {
  const [messages, setMessages] = useState<ChatMsg[]>([
    { role: 'assistant', content: "Hi! I can help you understand this run's status, diagnose failures, and suggest next steps. What would you like to know?" },
  ])
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [aiAvailable, setAiAvailable] = useState<boolean | null>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    apiAiStatus().then(r => setAiAvailable(r.available)).catch(() => setAiAvailable(false))
  }, [])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  async function sendMessage(text: string) {
    if (!text.trim() || streaming) return
    const userMsg: ChatMsg = { role: 'user', content: text.trim() }
    const history = [...messages, userMsg]
    setMessages(history)
    setInput('')
    setStreaming(true)

    // Add empty assistant bubble
    setMessages(prev => [...prev, { role: 'assistant', content: '', streaming: true }])

    try {
      const apiMsgs = history.map(m => ({ role: m.role, content: m.content }))
      let full = ''
      for await (const chunk of apiChatStream(runId, apiMsgs)) {
        full += chunk
        setMessages(prev => {
          const copy = [...prev]
          copy[copy.length - 1] = { role: 'assistant', content: full, streaming: true }
          return copy
        })
      }
      setMessages(prev => {
        const copy = [...prev]
        copy[copy.length - 1] = { role: 'assistant', content: full }
        return copy
      })
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Something went wrong'
      setMessages(prev => {
        const copy = [...prev]
        copy[copy.length - 1] = { role: 'assistant', content: `Error: ${msg}` }
        return copy
      })
    } finally {
      setStreaming(false)
    }
  }

  function handleKey(e: React.KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(input) }
  }

  return (
    <div className="flex flex-col h-full" style={{ backgroundColor: '#0F172A' }}>
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/10 flex-shrink-0">
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-lg bg-blue-600 flex items-center justify-center flex-shrink-0">
            <svg className="w-4 h-4 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
            </svg>
          </div>
          <div>
            <p className="text-white text-sm font-semibold leading-tight">AI Assistant</p>
            <p className="text-xs mt-0.5 flex items-center gap-1.5">
              <span className={`w-1.5 h-1.5 rounded-full ${aiAvailable ? 'bg-emerald-400' : aiAvailable === false ? 'bg-red-400' : 'bg-gray-500'}`} />
              <span className={aiAvailable ? 'text-emerald-400' : 'text-slate-500'}>
                {aiAvailable === null ? 'Checking…' : aiAvailable ? 'Online' : 'Not configured'}
              </span>
            </p>
          </div>
        </div>
        <button onClick={onClose} className="text-slate-500 hover:text-white transition-colors p-1">
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>

      {/* Not configured warning */}
      {aiAvailable === false && (
        <div className="mx-3 mt-3 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2 text-xs text-amber-300 flex-shrink-0">
          Set <code className="bg-white/10 px-1 rounded font-mono">ANTHROPIC_API_KEY</code> on the server to enable AI.
        </div>
      )}

      {/* Messages */}
      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-3">
        {messages.map((msg, i) => (
          <div key={i} className={`flex gap-2 ${msg.role === 'user' ? 'flex-row-reverse' : ''}`}>
            {msg.role === 'assistant' && (
              <div className="w-6 h-6 rounded-full bg-blue-600 flex items-center justify-center flex-shrink-0 mt-0.5">
                <svg className="w-3 h-3 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                    d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
                </svg>
              </div>
            )}
            <div className={`max-w-[85%] rounded-xl px-3 py-2 text-xs leading-relaxed ${
              msg.role === 'user'
                ? 'bg-blue-600 text-white rounded-tr-sm'
                : 'bg-white/8 text-slate-200 rounded-tl-sm border border-white/5'
            }`}>
              {msg.content || (msg.streaming && (
                <span className="flex gap-1 items-center py-0.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-slate-400 animate-bounce" style={{ animationDelay: '0ms' }} />
                  <span className="w-1.5 h-1.5 rounded-full bg-slate-400 animate-bounce" style={{ animationDelay: '150ms' }} />
                  <span className="w-1.5 h-1.5 rounded-full bg-slate-400 animate-bounce" style={{ animationDelay: '300ms' }} />
                </span>
              ))}
              {msg.streaming && msg.content && (
                <span className="inline-block w-0.5 h-3 bg-blue-400 ml-0.5 animate-pulse align-middle" />
              )}
            </div>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>

      {/* Quick prompts */}
      {!streaming && aiAvailable && (
        <div className="px-3 pb-2 flex-shrink-0 flex flex-wrap gap-1.5">
          {QUICK_PROMPTS.map(q => (
            <button
              key={q.label}
              onClick={() => sendMessage(q.prompt)}
              className="text-xs bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white border border-white/10 rounded-full px-2.5 py-1 transition-all"
            >
              {q.label}
            </button>
          ))}
        </div>
      )}

      {/* Input */}
      <div className="px-3 pb-3 flex-shrink-0">
        <div className="flex items-end gap-2 bg-white/5 border border-white/10 rounded-xl px-3 py-2 focus-within:border-blue-500/50 transition-colors">
          <textarea
            ref={textareaRef}
            rows={1}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={handleKey}
            disabled={streaming || !aiAvailable}
            placeholder={aiAvailable ? 'Ask about this run… (Enter to send)' : 'AI not available'}
            className="flex-1 bg-transparent text-slate-200 text-xs placeholder-slate-600 resize-none focus:outline-none min-h-[20px] max-h-24"
            style={{ lineHeight: '1.4' }}
          />
          <button
            onClick={() => sendMessage(input)}
            disabled={!input.trim() || streaming || !aiAvailable}
            className="w-7 h-7 flex items-center justify-center rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-30 disabled:cursor-not-allowed transition-all flex-shrink-0"
          >
            {streaming
              ? <span className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin" />
              : <svg className="w-3.5 h-3.5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
                </svg>
            }
          </button>
        </div>
        <p className="text-slate-700 text-xs mt-1.5 text-center">Shift+Enter for newline</p>
      </div>
    </div>
  )
}

// ── Main page ──────────────────────────────────────────────────────────────

export default function MonitorPage() {
  const { state } = useApp()

  const [runs, setRuns] = useState<Run[]>([])
  const [selectedRunId, setSelectedRunId] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [autoRefresh, setAutoRefresh] = useState(false)
  const [updatingCell, setUpdatingCell] = useState<string | null>(null)
  const [deletingRun, setDeletingRun] = useState(false)
  const [creatingRun, setCreatingRun] = useState(false)
  const [lastRefreshed, setLastRefreshed] = useState<string | null>(null)
  const [chatOpen, setChatOpen] = useState(false)

  const selectedRun = runs.find(r => r.id === selectedRunId) ?? null

  const fetchRuns = useCallback(async () => {
    if (!state.projectId) return
    setLoading(true)
    setError('')
    try {
      const data: Run[] = await apiListRuns(state.projectId)
      setRuns(data)
      if (data.length > 0 && selectedRunId === null) {
        setSelectedRunId(data[0].id)
        setLastRefreshed(data[0].updated_at)
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to load runs')
    } finally {
      setLoading(false)
    }
  }, [state.projectId, selectedRunId])

  useEffect(() => { fetchRuns() }, [state.projectId])  // eslint-disable-line

  useEffect(() => {
    if (!autoRefresh || !selectedRunId) return
    const id = setInterval(() => handleRefresh(), 30_000)
    return () => clearInterval(id)
  }, [autoRefresh, selectedRunId])  // eslint-disable-line

  async function handleRefresh() {
    if (!selectedRunId) return
    setRefreshing(true)
    setError('')
    try {
      const result = await apiRefreshRun(selectedRunId)
      setRuns(prev => prev.map(r =>
        r.id === selectedRunId ? { ...r, status_data: result.status_data, updated_at: result.updated_at } : r
      ))
      setLastRefreshed(result.updated_at)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Refresh failed')
    } finally {
      setRefreshing(false)
    }
  }

  async function handleStatusChange(kit: string, flow: string, newStatus: Status) {
    if (!selectedRunId) return
    const key = `${kit}::${flow}`
    setUpdatingCell(key)
    try {
      const result = await apiPatchRunStatus(selectedRunId, kit, flow, newStatus)
      setRuns(prev => prev.map(r => r.id === selectedRunId ? { ...r, status_data: result.status_data } : r))
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Update failed')
    } finally {
      setUpdatingCell(null)
    }
  }

  async function handleDeleteRun() {
    if (!selectedRunId || !confirm('Delete this run? This cannot be undone.')) return
    setDeletingRun(true)
    try {
      await apiDeleteRun(selectedRunId)
      const remaining = runs.filter(r => r.id !== selectedRunId)
      setRuns(remaining)
      setSelectedRunId(remaining[0]?.id ?? null)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Delete failed')
    } finally {
      setDeletingRun(false)
    }
  }

  async function handleCreateRun() {
    if (!state.projectId) return
    if (state.selectedKits.length === 0) { setError('No kits selected in the current project.'); return }
    if (!state.projectDetails.run_job_path) { setError('Run-job path is not set. Fill it in on the Project page.'); return }
    setCreatingRun(true)
    setError('')
    try {
      const kitsFlows: Record<string, string[]> = {}
      for (const kit of state.selectedKits) kitsFlows[kit.name] = kit.selected_flows
      const created = await apiCreateRun(state.projectId, {
        run_job_path: state.projectDetails.run_job_path,
        kits_flows: kitsFlows,
      })
      await fetchRuns()
      setSelectedRunId(created.id)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to create run')
    } finally {
      setCreatingRun(false)
    }
  }

  const allFlows = selectedRun ? Array.from(new Set(Object.values(selectedRun.kits_flows).flat())) : []
  const counts = selectedRun ? countByStatus(selectedRun.status_data) : null
  const total = counts ? Object.values(counts).reduce((a, b) => a + b, 0) : 0
  const doneCount = counts?.done ?? 0
  const progress = total > 0 ? Math.round((doneCount / total) * 100) : 0

  if (!state.projectId) {
    return (
      <div className="p-8 max-w-2xl">
        <div className="mb-7">
          <h1 className="text-2xl font-bold text-gray-900">Run Monitor</h1>
          <p className="text-sm text-gray-500 mt-0.5">Track kit and flow execution status</p>
        </div>
        <div className="flex flex-col items-center justify-center py-20 bg-white rounded-2xl border-2 border-dashed border-gray-200">
          <div className="w-14 h-14 rounded-2xl bg-blue-50 flex items-center justify-center mb-4">
            <svg className="w-7 h-7 text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5}
                d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
            </svg>
          </div>
          <p className="text-gray-700 font-semibold mb-1">No project loaded</p>
          <p className="text-gray-400 text-sm">Open a project from the Projects page first.</p>
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-screen">
      {/* ── Main content ──────────────────────────────────────────────────── */}
      <div className="flex-1 min-w-0 p-8 overflow-auto">
        {/* Header */}
        <div className="flex items-start justify-between mb-6">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Run Monitor</h1>
            <p className="text-sm text-gray-500 mt-0.5">
              {state.projectName
                ? <>Project: <span className="font-semibold text-gray-700">{state.projectName}</span></>
                : 'Track kit and flow execution status'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {/* AI toggle */}
            <button
              onClick={() => setChatOpen(o => !o)}
              className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium border transition-all ${
                chatOpen
                  ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                  : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50 hover:border-gray-300'
              }`}
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                  d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
              </svg>
              AI Assistant
            </button>

            <button onClick={handleCreateRun} disabled={creatingRun} className="btn-primary">
              {creatingRun ? <><span className="spinner" />Creating&hellip;</> : (
                <>
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                  </svg>
                  New Run
                </>
              )}
            </button>
          </div>
        </div>

        {/* Error */}
        {error && (
          <div className="mb-5 flex items-start gap-3 bg-red-50 border border-red-200 text-red-700 rounded-xl px-4 py-3 text-sm">
            <svg className="w-4 h-4 mt-0.5 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
              <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
            </svg>
            <span>{error}</span>
            <button onClick={() => setError('')} className="ml-auto text-red-400 hover:text-red-600">✕</button>
          </div>
        )}

        {loading && (
          <div className="flex items-center gap-2 text-gray-400 text-sm py-10">
            <span className="spinner border-gray-300 border-t-gray-600" />Loading runs&hellip;
          </div>
        )}

        {!loading && runs.length === 0 && (
          <div className="flex flex-col items-center justify-center py-20 bg-white rounded-2xl border-2 border-dashed border-gray-200">
            <div className="w-14 h-14 rounded-2xl bg-gray-50 flex items-center justify-center mb-4">
              <svg className="w-7 h-7 text-gray-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5}
                  d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
              </svg>
            </div>
            <p className="text-gray-700 font-semibold mb-1">No runs yet</p>
            <p className="text-gray-400 text-sm mb-5">Download a setup JSON from the LSF page to automatically create a run, or create one manually.</p>
            <button onClick={handleCreateRun} disabled={creatingRun} className="btn-primary">
              {creatingRun ? <><span className="spinner" />Creating&hellip;</> : 'Create Run'}
            </button>
          </div>
        )}

        {!loading && runs.length > 0 && (
          <div className="space-y-5">
            {/* Run selector */}
            <div className="bg-white border border-gray-200 rounded-xl shadow-sm px-5 py-4">
              <div className="flex flex-wrap items-center gap-3">
                <label className="text-xs font-semibold text-gray-500 uppercase tracking-widest">Run</label>
                <select value={selectedRunId ?? ''} onChange={e => {
                  const id = Number(e.target.value)
                  setSelectedRunId(id)
                  const r = runs.find(x => x.id === id)
                  if (r) setLastRefreshed(r.updated_at)
                }} className="select-field py-1.5 text-sm">
                  {runs.map(r => (
                    <option key={r.id} value={r.id}>Run #{r.id} — {fmt(r.created_at)}</option>
                  ))}
                </select>

                <div className="flex items-center gap-2 ml-auto">
                  <button onClick={() => setAutoRefresh(a => !a)}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all ${
                      autoRefresh ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-gray-50 text-gray-500 border-gray-200 hover:bg-gray-100'
                    }`}>
                    <span className={`w-2 h-2 rounded-full ${autoRefresh ? 'bg-emerald-500 animate-pulse' : 'bg-gray-300'}`} />
                    Auto {autoRefresh ? 'ON' : 'OFF'}
                  </button>
                  <button onClick={handleRefresh} disabled={refreshing} className="btn-ghost py-1.5 px-3 text-xs">
                    <svg className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                        d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                    </svg>
                    {refreshing ? 'Scanning…' : 'Refresh'}
                  </button>
                  <button onClick={handleDeleteRun} disabled={deletingRun}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white border border-red-200 text-red-500 hover:bg-red-50 transition-all disabled:opacity-50">
                    {deletingRun ? <span className="spinner" /> : (
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                          d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                      </svg>
                    )}
                    Delete
                  </button>
                </div>
              </div>
              {selectedRun && (
                <div className="mt-3 flex items-center gap-2">
                  <span className="text-xs text-gray-400 font-medium">Path:</span>
                  <code className="text-xs font-mono text-gray-600 bg-gray-50 border border-gray-100 rounded px-2 py-0.5 truncate max-w-xl">
                    {selectedRun.run_job_path || <span className="italic text-gray-300">not set</span>}
                  </code>
                  {lastRefreshed && (
                    <span className="ml-auto text-xs text-gray-400 flex-shrink-0">Scanned {timeAgo(lastRefreshed)}</span>
                  )}
                </div>
              )}
            </div>

            {/* Progress summary */}
            {selectedRun && counts && (
              <div className="bg-white border border-gray-200 rounded-xl shadow-sm px-5 py-4">
                <div className="flex items-center justify-between mb-3">
                  <span className="text-xs font-semibold text-gray-500 uppercase tracking-widest">Progress</span>
                  <span className="text-sm font-bold text-gray-700">{doneCount}/{total} done</span>
                </div>
                <div className="h-2.5 rounded-full bg-gray-100 overflow-hidden mb-4">
                  <div className="h-full rounded-full bg-emerald-500 transition-all duration-500" style={{ width: `${progress}%` }} />
                </div>
                <div className="grid grid-cols-4 gap-3">
                  {([
                    { key: 'done',    label: 'Done',    color: 'text-emerald-600', bg: 'bg-emerald-50 border-emerald-100' },
                    { key: 'running', label: 'Running', color: 'text-blue-600',    bg: 'bg-blue-50 border-blue-100' },
                    { key: 'failed',  label: 'Failed',  color: 'text-red-500',     bg: 'bg-red-50 border-red-100' },
                    { key: 'pending', label: 'Pending', color: 'text-gray-400',    bg: 'bg-gray-50 border-gray-100' },
                  ] as const).map(({ key, label, color, bg }) => (
                    <div key={key} className={`rounded-lg border px-3 py-2 text-center ${bg}`}>
                      <p className={`text-xl font-bold ${color}`}>{counts[key] ?? 0}</p>
                      <p className="text-xs text-gray-500 mt-0.5">{label}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Status grid */}
            {selectedRun && allFlows.length > 0 && (
              <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
                <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
                  <p className="section-label">Kit × Flow Status</p>
                  <p className="text-xs text-gray-400">Click any cell to manually override its status</p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm border-collapse">
                    <thead>
                      <tr className="bg-gray-50 border-b border-gray-100">
                        <th className="text-left px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wider whitespace-nowrap sticky left-0 bg-gray-50 border-r border-gray-100 min-w-[220px]">
                          Kit
                        </th>
                        {allFlows.map(flow => (
                          <th key={flow} className="px-3 py-3 text-center text-xs font-semibold text-gray-500 uppercase tracking-wider whitespace-nowrap min-w-[90px]">
                            {flow}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {Object.entries(selectedRun.kits_flows).map(([kit, flows], idx) => {
                        const rowStatuses = selectedRun.status_data[kit] ?? {}
                        const allDone = flows.every(f => rowStatuses[f] === 'done')
                        const anyFailed = flows.some(f => rowStatuses[f] === 'failed')
                        return (
                          <tr key={kit} className={`border-b border-gray-50 transition-colors ${
                            anyFailed ? 'bg-red-50/30' : allDone ? 'bg-emerald-50/20' : idx % 2 === 0 ? 'bg-white' : 'bg-gray-50/40'
                          }`}>
                            <td className="px-4 py-2.5 sticky left-0 bg-inherit border-r border-gray-100">
                              <div className="flex items-center gap-2">
                                <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${anyFailed ? 'bg-red-400' : allDone ? 'bg-emerald-400' : 'bg-blue-400'}`} />
                                <span className="font-mono text-xs text-gray-700 truncate max-w-[190px]" title={kit}>{kit}</span>
                              </div>
                            </td>
                            {allFlows.map(flow => {
                              const inKit = flows.includes(flow)
                              const status = (rowStatuses[flow] ?? 'unknown') as Status
                              return (
                                <td key={flow} className="px-3 py-2 text-center">
                                  {inKit ? (
                                    <StatusCell
                                      status={status}
                                      onPick={s => handleStatusChange(kit, flow, s)}
                                      updating={updatingCell === `${kit}::${flow}`}
                                    />
                                  ) : (
                                    <span className="text-gray-200 text-xs select-none">—</span>
                                  )}
                                </td>
                              )
                            })}
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="px-5 py-3 bg-gray-50 border-t border-gray-100 flex items-center gap-4 flex-wrap">
                  <span className="text-xs text-gray-400 font-medium">Legend:</span>
                  {CYCLE.map(s => (
                    <span key={s} className="flex items-center gap-1.5 text-xs text-gray-500">
                      <span className={`w-5 h-5 flex items-center justify-center rounded border text-xs font-bold ${STATUS_STYLES[s]}`}>{STATUS_ICON[s]}</span>
                      {STATUS_LABEL[s]}
                    </span>
                  ))}
                  <span className="flex items-center gap-1.5 text-xs text-gray-400 ml-auto">
                    <span className="text-gray-300 text-sm font-bold">—</span>
                    Flow not in this kit
                  </span>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── AI Chat panel ─────────────────────────────────────────────────── */}
      {chatOpen && selectedRunId && (
        <div
          className="flex-shrink-0 border-l border-white/10 flex flex-col"
          style={{ width: 360, backgroundColor: '#0F172A', minHeight: '100vh' }}
        >
          <ChatPanel runId={selectedRunId} onClose={() => setChatOpen(false)} />
        </div>
      )}
    </div>
  )
}
