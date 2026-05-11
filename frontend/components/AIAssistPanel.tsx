'use client'

import { useState, useEffect, useRef } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { useApp, AppState, PATH_FLOWS, DUAL_PATH_FLOWS } from '@/lib/store'
import { apiOllamaStatus, apiFilesChatStream, apiAgentTurn } from '@/lib/api'
import { applyActions } from '@/lib/agent/dispatcher'
import type { AgentAction } from '@/lib/agent/grammar'
import { buildAgentStatePayload } from '@/lib/agent/buildState'
import AgentWizard from '@/components/AgentWizard'

// ── Types ─────────────────────────────────────────────────────────────────

interface AIChatMsg {
  role: 'user' | 'assistant' | 'system'
  content: string
  streaming?: boolean
  appliedActions?: string[]
  tier?: 'rule' | 'fast' | 'heavy'
}

interface AIActions {
  select_kits?:    string[]
  deselect_kits?:  string[]
  select_flows?:   string[]
  deselect_flows?: string[]
  select_views?:   string[]
  deselect_views?: string[]
  set_kit_flows?:  { kit: string; flows: string[] }[]
  set_flow_paths?: { flow: string; path?: string; cell_list_path?: string; pvt_list_path?: string }[]
}

const CHAT_STORAGE_KEY = 'kit_assistant_chat_v1'
const MODE_STORAGE_KEY = 'kit_assistant_mode_v1'

type PanelMode = 'chat' | 'guide'

const KIT_WELCOME: AIChatMsg = {
  role: 'assistant',
  content: "Hi! I can help you select kits, flows, and views across any page. I can see your current selection — just ask.",
}

// Legacy alias kept for storage compat
const WELCOME_MSG = KIT_WELCOME

const KIT_QUICK_PROMPTS = [
  { label: 'Review selection',      prompt: 'Review my current kit and flow selection. Are there any gaps or issues?' },
  { label: 'Recommend flows',       prompt: 'Which QA flows should I enable for a full customer release? Please apply your recommendation.' },
  { label: 'Minimal qualification', prompt: 'What is the minimal set of flows needed for an initial kit qualification? Apply your selection.' },
  { label: 'Explain VALKIT',        prompt: 'Explain what VALKIT checks and when I should enable it.' },
]

const FILE_QUICK_PROMPTS = [
  { label: 'Summarize',   prompt: 'Summarize the contents of this file. What are the key results or findings?' },
  { label: 'Find errors', prompt: 'Are there any errors, warnings, or failures in this file? List them.' },
  { label: 'Explain',     prompt: 'Explain what this file represents and what each section means.' },
  { label: 'Key numbers', prompt: 'Extract the most important numbers, metrics, or statistics from this file.' },
]

// Keep these for backward compat
const QUICK_PROMPTS = KIT_QUICK_PROMPTS

// ── Per-kit flow & path form ──────────────────────────────────────────────

function KitFlowForm({
  applyActions,
  addSystemMsg,
}: {
  applyActions: (a: AIActions) => string[]
  addSystemMsg: (msg: string) => void
}) {
  const { state } = useApp()
  const [selectedKit, setSelectedKit]     = useState('')
  const [selectedFlows, setSelectedFlows] = useState<string[]>([])
  const [crossfirePath, setCrossfirePath] = useState('')
  const [valkitPath, setValkitPath]       = useState('')
  const [runcvPath, setRuncvPath]         = useState('')
  const [expanded, setExpanded]           = useState(false)

  const allKits      = Object.entries(state.kitGroups).flatMap(([, g]) => g.kits.map(k => k.name))
  const availFlows   = state.availableQaFlows

  function apply() {
    if (!selectedKit) return
    const actions: AIActions = {}
    if (selectedFlows.length > 0) actions.set_kit_flows = [{ kit: selectedKit, flows: selectedFlows }]
    const paths: NonNullable<AIActions['set_flow_paths']> = []
    if (crossfirePath) paths.push({ flow: 'CROSSFIRE', path: crossfirePath })
    if (valkitPath)    paths.push({ flow: 'VALKIT',    path: valkitPath })
    if (runcvPath)     paths.push({ flow: 'RUNCV',     path: runcvPath })
    if (paths.length > 0) actions.set_flow_paths = paths
    if (Object.keys(actions).length === 0) return
    addSystemMsg(applyActions(actions).join(' · '))
    setSelectedKit(''); setSelectedFlows([]); setCrossfirePath(''); setValkitPath(''); setRuncvPath('')
  }

  return (
    <div className="border border-white/8 rounded-lg overflow-hidden">
      <button
        onClick={() => setExpanded(o => !o)}
        className="w-full flex items-center justify-between px-3 py-2 text-[10px] font-semibold text-slate-500 hover:text-slate-300 hover:bg-white/5 transition-colors uppercase tracking-widest"
      >
        Per-kit flows & paths
        <svg className={`w-3 h-3 transition-transform ${expanded ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {expanded && (
        <div className="px-3 pb-3 space-y-2">
          <select
            value={selectedKit}
            onChange={e => setSelectedKit(e.target.value)}
            className="w-full bg-white/5 border border-white/10 text-slate-300 text-xs rounded px-2 py-1.5 focus:outline-none focus:border-violet-500/50"
          >
            <option value="">— Select a kit —</option>
            {allKits.map(k => <option key={k} value={k}>{k}</option>)}
          </select>

          {selectedKit && (
            <>
              <div>
                <p className="text-[10px] text-slate-600 mb-1">Flows to run on this kit</p>
                <div className="flex flex-wrap gap-1">
                  {availFlows.map(f => (
                    <button
                      key={f}
                      onClick={() => setSelectedFlows(prev => prev.includes(f) ? prev.filter(x => x !== f) : [...prev, f])}
                      className={`text-[10px] px-2 py-0.5 rounded border transition-all ${
                        selectedFlows.includes(f)
                          ? 'bg-violet-600 border-violet-500 text-white'
                          : 'bg-white/5 border-white/10 text-slate-500 hover:text-white'
                      }`}
                    >
                      {f}
                    </button>
                  ))}
                </div>
              </div>

              {(['CROSSFIRE', 'VALKIT', 'RUNCV'] as const).map(flow => {
                const val    = flow === 'CROSSFIRE' ? crossfirePath : flow === 'VALKIT' ? valkitPath : runcvPath
                const setter = flow === 'CROSSFIRE' ? setCrossfirePath : flow === 'VALKIT' ? setValkitPath : setRuncvPath
                return (
                  <div key={flow}>
                    <p className="text-[10px] text-slate-600 mb-1">{flow} path</p>
                    <input
                      type="text"
                      value={val}
                      onChange={e => setter(e.target.value)}
                      placeholder={`/path/to/${flow.toLowerCase()}`}
                      className="w-full bg-white/5 border border-white/10 text-slate-300 text-xs rounded px-2 py-1.5 font-mono placeholder-slate-700 focus:outline-none focus:border-violet-500/50"
                    />
                  </div>
                )
              })}

              <button onClick={apply} className="w-full py-1.5 text-xs font-semibold bg-violet-600 hover:bg-violet-500 text-white rounded transition-colors">
                Apply to {selectedKit}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}

// ── Main panel ────────────────────────────────────────────────────────────

export default function AIAssistPanel({ onClose }: { onClose: () => void }) {
  const { state, dispatch } = useApp()
  const pathname = usePathname()
  const router = useRouter()
  const stateRef = useRef<AppState>(state)
  stateRef.current = state

  // Kit assistant messages (persisted)
  const [kitMessages, setKitMessages]   = useState<AIChatMsg[]>([KIT_WELCOME])
  // File Q&A messages (session only, cleared when file changes)
  const [fileMessages, setFileMessages] = useState<AIChatMsg[]>([])
  const [input, setInput]               = useState('')
  const [streaming, setStreaming]       = useState(false)
  const [ollamaInfo, setOllamaInfo]     = useState<{ available: boolean; models: string[] } | null>(null)
  const [model, setModel]               = useState('')
  const [qaOpen, setQaOpen]             = useState(false)
  const [forceHeavy, setForceHeavy]     = useState(false)
  const [activeTier, setActiveTier]     = useState<'rule' | 'fast' | 'heavy' | null>(null)
  const [panelMode, setPanelMode]       = useState<PanelMode>('chat')
  const bottomRef = useRef<HTMLDivElement>(null)
  const prevFilePathRef = useRef<string | null>(null)

  // Map current path to the page name the kernel expects
  const currentPage = pathname?.startsWith('/explorer/') ? pathname.replace('/explorer/', '') : ''

  // Current mode: 'file' when a viewable text file is open in Reports, else 'kit'
  const fileContext = state.fileContext
  const isFileMode = !!fileContext && fileContext.content !== null

  // Derive displayed messages from mode
  const messages = isFileMode ? fileMessages : kitMessages
  const setMessages = isFileMode ? setFileMessages : setKitMessages

  // ── Persistence (kit messages only) ──────────────────────────────────
  useEffect(() => {
    try {
      const saved = localStorage.getItem(CHAT_STORAGE_KEY)
      if (saved) {
        const parsed: AIChatMsg[] = JSON.parse(saved)
        const clean = parsed.filter(m => !m.streaming)
        if (clean.length > 0) setKitMessages(clean)
      }
      const savedMode = localStorage.getItem(MODE_STORAGE_KEY)
      if (savedMode === 'chat' || savedMode === 'guide') setPanelMode(savedMode)
    } catch {}
  }, [])

  useEffect(() => {
    try { localStorage.setItem(MODE_STORAGE_KEY, panelMode) } catch {}
  }, [panelMode])

  useEffect(() => {
    try {
      localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(kitMessages.filter(m => !m.streaming).slice(-60)))
    } catch {}
  }, [kitMessages])

  // ── Reset file chat when a different file becomes active ─────────────
  useEffect(() => {
    const currentPath = fileContext?.filePath ?? null
    if (currentPath !== prevFilePathRef.current) {
      prevFilePathRef.current = currentPath
      if (currentPath) {
        setFileMessages([{
          role: 'assistant',
          content: `I'm ready to answer questions about **${fileContext!.fileName}**.${fileContext!.isPartial ? ' (Only a portion of the file is loaded — answers are based on visible content.)' : ''}`,
        }])
      }
    }
  }, [fileContext])

  // ── Ollama status ─────────────────────────────────────────────────────
  useEffect(() => {
    apiOllamaStatus()
      .then(r => { setOllamaInfo(r); if (r.models?.length > 0) setModel(r.models[0]) })
      .catch(() => setOllamaInfo({ available: false, models: [] }))
  }, [])

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [messages])

  // ── Context builder (reads live state) ───────────────────────────────
  function getContext() {
    const s = stateRef.current
    const availableKits: Record<string, string[]> = {}
    for (const [type, group] of Object.entries(s.kitGroups)) availableKits[type] = group.kits.map(k => k.name)
    return {
      release_path:     s.releasePath,
      available_kits:   availableKits,
      selected_kits:    s.selectedKits.map(k => ({ name: k.name, type: k.type, selected_flows: k.selected_flows })),
      available_flows:  s.availableQaFlows,
      selected_flows:   s.selectedQaFlows,
      available_views:  s.availableViews,
      selected_views:   s.selectedViews,
      flow_paths:       s.flowPaths,
      project_tech:     s.projectDetails.tech,
      project_customer: s.projectDetails.customer,
    }
  }

  // ── Helpers ───────────────────────────────────────────────────────────
  function addSystemMsg(content: string) { setMessages(prev => [...prev, { role: 'system', content }]) }
  function clearChat() {
    if (isFileMode) {
      setFileMessages([{
        role: 'assistant',
        content: `I'm ready to answer questions about **${fileContext!.fileName}**.`,
      }])
    } else {
      setKitMessages([KIT_WELCOME])
      localStorage.removeItem(CHAT_STORAGE_KEY)
    }
  }

  // ── Quick actions ─────────────────────────────────────────────────────
  function doSelectAllKits() {
    const s = stateRef.current; let count = 0
    for (const [type, group] of Object.entries(s.kitGroups)) {
      dispatch({ type: 'SET_KITS_FOR_GROUP', payload: { type, kits: group.kits.map(k => ({ name: k.name, type, raw_flows: k.raw_flows, selected_flows: [] })), select: true } })
      count += group.kits.length
    }
    addSystemMsg(`Selected all ${count} kits across ${Object.keys(s.kitGroups).length} type(s)`)
  }
  function doClearKits() { dispatch({ type: 'CLEAR_KITS' }); addSystemMsg('Cleared all kit selections') }
  function doAllFlows() {
    const s = stateRef.current
    dispatch({ type: 'SET_ALL_QA_FLOWS', payload: s.availableQaFlows })
    addSystemMsg(`Enabled all ${s.availableQaFlows.length} QA flows`)
  }
  function doClearFlows() { dispatch({ type: 'SET_ALL_QA_FLOWS', payload: [] }); addSystemMsg('Disabled all QA flows') }
  function doMinimalFlows() {
    const s = stateRef.current
    const minimal = ['DATASHEETCHECKER', 'NDM_GENERATION', 'VALKIT'].filter(f => s.availableQaFlows.includes(f))
    dispatch({ type: 'SET_ALL_QA_FLOWS', payload: minimal })
    addSystemMsg(`Applied minimal flows: ${minimal.join(', ')}`)
  }
  function doAllViews() {
    const s = stateRef.current
    dispatch({ type: 'SET_ALL_VIEWS', payload: s.availableViews })
    addSystemMsg(`Selected all ${s.availableViews.length} views`)
  }
  function doClearViews() { dispatch({ type: 'SET_ALL_VIEWS', payload: [] }); addSystemMsg('Cleared all view selections') }

  // ── AI action executor ────────────────────────────────────────────────
  function applyAIActions(actions: AIActions): string[] {
    const s = stateRef.current
    const summary: string[] = []

    for (const kitName of actions.select_kits ?? []) {
      if (s.selectedKits.find(k => k.name === kitName)) continue
      for (const [type, group] of Object.entries(s.kitGroups)) {
        const kit = group.kits.find(k => k.name === kitName)
        if (kit) { dispatch({ type: 'TOGGLE_KIT', payload: { name: kit.name, type, raw_flows: kit.raw_flows, selected_flows: [] } }); summary.push(`+ kit: ${kitName}`); break }
      }
    }
    for (const kitName of actions.deselect_kits ?? []) {
      const ex = s.selectedKits.find(k => k.name === kitName)
      if (ex) { dispatch({ type: 'TOGGLE_KIT', payload: ex }); summary.push(`- kit: ${kitName}`) }
    }
    for (const flow of actions.select_flows ?? []) {
      if (!s.selectedQaFlows.includes(flow)) { dispatch({ type: 'TOGGLE_QA_FLOW', payload: flow }); summary.push(`+ flow: ${flow}`) }
    }
    for (const flow of actions.deselect_flows ?? []) {
      if (s.selectedQaFlows.includes(flow)) { dispatch({ type: 'TOGGLE_QA_FLOW', payload: flow }); summary.push(`- flow: ${flow}`) }
    }
    for (const view of actions.select_views ?? []) {
      if (!s.selectedViews.includes(view)) { dispatch({ type: 'TOGGLE_VIEW', payload: view }); summary.push(`+ view: ${view}`) }
    }
    for (const view of actions.deselect_views ?? []) {
      if (s.selectedViews.includes(view)) { dispatch({ type: 'TOGGLE_VIEW', payload: view }); summary.push(`- view: ${view}`) }
    }
    for (const { kit, flows } of actions.set_kit_flows ?? []) {
      if (!s.selectedKits.find(k => k.name === kit)) {
        for (const [type, group] of Object.entries(s.kitGroups)) {
          const found = group.kits.find(k => k.name === kit)
          if (found) { dispatch({ type: 'TOGGLE_KIT', payload: { name: found.name, type, raw_flows: found.raw_flows, selected_flows: [] } }); break }
        }
      }
      dispatch({ type: 'SET_KIT_FLOWS', payload: { kitName: kit, flows } })
      summary.push(`⟳ ${kit} → ${flows.join(', ') || 'no flows'}`)
    }
    for (const { flow, path, cell_list_path, pvt_list_path } of actions.set_flow_paths ?? []) {
      dispatch({ type: 'SET_FLOW_PATH', payload: { flow, config: { path, cell_list_path, pvt_list_path } } })
      summary.push(`⟳ path ${flow}: ${path || `cell=${cell_list_path} pvt=${pvt_list_path}`}`)
    }
    return summary
  }

  // ── Send message ──────────────────────────────────────────────────────
  async function sendMessage(text: string) {
    if (!text.trim() || streaming) return
    const userText = text.trim()
    const userMsg: AIChatMsg = { role: 'user', content: userText }
    const history = [...messages.filter(m => m.role !== 'system'), userMsg]
    setMessages(prev => [...prev, userMsg, { role: 'assistant', content: '', streaming: true }])
    setInput('')
    setStreaming(true)
    try {
      const apiMsgs = history.map(m => ({ role: m.role as 'user' | 'assistant', content: m.content }))
      let full = ''

      if (isFileMode && fileContext) {
        // File Q&A mode — use files/chat endpoint
        for await (const chunk of apiFilesChatStream(apiMsgs, {
          file_path: fileContext.filePath,
          file_name: fileContext.fileName,
          content: fileContext.content ?? undefined,
          is_partial: fileContext.isPartial,
        }, model || undefined)) {
          full += chunk
          setMessages(prev => { const c = [...prev]; c[c.length - 1] = { role: 'assistant', content: full, streaming: true }; return c })
        }
      } else {
        // Kit assistant mode — talk to the agent kernel
        const statePayload = buildAgentStatePayload(stateRef.current)
        let actions: AgentAction[] = []
        let currentTier: 'rule' | 'fast' | 'heavy' | null = null
        for await (const event of apiAgentTurn({
          user_message: userText,
          page: currentPage,
          state: statePayload,
          history: apiMsgs.slice(0, -1),    // last entry is the user msg already on the wire
          mode: 'chat',
          force_tier: forceHeavy ? 'heavy' : undefined,
        })) {
          if (event.kind === 'meta') {
            currentTier = event.tier
            setActiveTier(event.tier)
          } else if (event.kind === 'text') {
            full += event.text
            setMessages(prev => {
              const c = [...prev]
              c[c.length - 1] = { role: 'assistant', content: full, streaming: true, tier: currentTier ?? undefined }
              return c
            })
          } else if (event.kind === 'actions') {
            actions = event.actions as unknown as AgentAction[]
          } else if (event.kind === 'error') {
            throw new Error(event.error)
          }
        }
        // Apply actions through the dispatcher (handles confirm UX, navigation, API calls)
        if (actions.length > 0) {
          const summary: string[] = []
          const result = await applyActions(actions, {
            dispatch,
            getState: () => stateRef.current,
            navigate: (p: string) => router.push(p),
            notify: (msg: string) => summary.push(msg),
            notifyError: (msg: string) => summary.push(`Error: ${msg}`),
          })
          if (summary.length > 0 || result.applied.length > 0) {
            setMessages(prev => {
              const c = [...prev]
              c[c.length - 1] = { ...c[c.length - 1], appliedActions: summary }
              return c
            })
          }
        }
        setForceHeavy(false)   // think-harder is one-shot
      }

      setMessages(prev => { const c = [...prev]; c[c.length - 1] = { role: 'assistant', content: full, tier: activeTier ?? undefined }; return c })
      setActiveTier(null)
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Something went wrong'
      setMessages(prev => { const c = [...prev]; c[c.length - 1] = { role: 'assistant', content: `Error: ${msg}` }; return c })
    } finally {
      setStreaming(false)
    }
  }

  function handleKey(e: React.KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(input) }
  }

  const available = ollamaInfo?.available === true && (ollamaInfo?.models?.length ?? 0) > 0
  const hasData   = Object.keys(state.kitGroups).length > 0
  const quickPrompts = isFileMode ? FILE_QUICK_PROMPTS : KIT_QUICK_PROMPTS

  return (
    <div className="flex flex-col h-full" style={{ backgroundColor: '#0F172A' }}>

      {/* ── Header ─────────────────────────────────────────────────────── */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/10 flex-shrink-0">
        <div className="flex items-center gap-2.5">
          <div className={`w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0 ${isFileMode ? 'bg-blue-600' : 'bg-violet-600'}`}>
            {isFileMode ? (
              <svg className="w-4 h-4 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                  d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
              </svg>
            ) : (
              <svg className="w-4 h-4 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                  d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
              </svg>
            )}
          </div>
          <div>
            <p className="text-white text-sm font-semibold leading-tight">
              {isFileMode ? 'File Assistant' : 'AI Assistant'}
            </p>
            <p className="text-xs mt-0.5 flex items-center gap-1.5">
              <span className={`w-1.5 h-1.5 rounded-full ${ollamaInfo === null ? 'bg-gray-500' : available ? 'bg-emerald-400' : 'bg-red-400'}`} />
              <span className={available ? 'text-emerald-400' : 'text-slate-500'}>
                {ollamaInfo === null ? 'Checking…' : available ? `Ollama · ${model}` : 'Ollama offline'}
              </span>
              {activeTier && (
                <span className={`ml-1 px-1.5 py-px rounded-sm text-[9px] font-bold uppercase tracking-wider ${
                  activeTier === 'rule'  ? 'bg-emerald-500/20 text-emerald-300' :
                  activeTier === 'heavy' ? 'bg-amber-500/20 text-amber-300' :
                                           'bg-blue-500/20 text-blue-300'
                }`}>
                  {activeTier}
                </span>
              )}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button onClick={clearChat} className="text-slate-600 hover:text-slate-300 text-[10px] font-medium px-2 py-1 rounded hover:bg-white/5 transition-colors" title="Clear conversation">
            New chat
          </button>
          <button onClick={onClose} className="text-slate-500 hover:text-white transition-colors p-1">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      </div>

      {/* ── Mode toggle (kit assistant only — file mode keeps chat) ───── */}
      {!isFileMode && (
        <div className="flex-shrink-0 px-3 pt-3">
          <div className="flex items-center gap-1 bg-white/5 border border-white/10 rounded-lg p-0.5">
            <button
              onClick={() => setPanelMode('chat')}
              className={`flex-1 text-[11px] font-semibold py-1.5 rounded-md transition-colors ${
                panelMode === 'chat' ? 'bg-violet-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Chat
            </button>
            <button
              onClick={() => setPanelMode('guide')}
              className={`flex-1 text-[11px] font-semibold py-1.5 rounded-md transition-colors ${
                panelMode === 'guide' ? 'bg-violet-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Guide me
            </button>
          </div>
        </div>
      )}

      {/* ── Offline warning ───────────────────────────────────────────── */}
      {ollamaInfo && !available && (
        <div className="mx-3 mt-3 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2.5 text-xs text-amber-300 space-y-1 flex-shrink-0">
          {!ollamaInfo.available
            ? <p>Ollama not running. Start with <code className="bg-white/10 px-1 rounded font-mono">ollama serve</code></p>
            : <p>No models. Run <code className="bg-white/10 px-1 rounded font-mono">ollama pull llama3.2</code></p>}
        </div>
      )}

      {/* ── File context banner ──────────────────────────────────────── */}
      {isFileMode && fileContext && (
        <div className="mx-3 mt-3 flex items-start gap-2 bg-blue-500/10 border border-blue-500/25 rounded-lg px-3 py-2 flex-shrink-0">
          <svg className="w-3.5 h-3.5 text-blue-400 flex-shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
              d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
          </svg>
          <div className="flex-1 min-w-0">
            <p className="text-xs font-semibold text-blue-300 truncate">{fileContext.fileName}</p>
            <p className="text-[10px] text-blue-500 mt-0.5">
              {fileContext.isPartial ? 'Partial content loaded' : 'Full content loaded'} · file context active
            </p>
          </div>
        </div>
      )}

      {/* ── Model selector (multiple models only) ────────────────────── */}
      {available && (ollamaInfo?.models?.length ?? 0) > 1 && (
        <div className="px-3 pt-2 flex-shrink-0">
          <select value={model} onChange={e => setModel(e.target.value)}
            className="w-full bg-white/5 border border-white/10 text-slate-300 text-xs rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-blue-500/50">
            {ollamaInfo!.models.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
        </div>
      )}

      {/* ── Guide mode (replaces chat body) ──────────────────────────── */}
      {panelMode === 'guide' && !isFileMode && (
        <div className="flex-1 min-h-0">
          <AgentWizard />
        </div>
      )}

      {/* ── Chat body (selection strip → input) ──────────────────────── */}
      {(panelMode === 'chat' || isFileMode) && <>
      {/* ── Live selection strip (kit mode only) ─────────────────────── */}
      {hasData && !isFileMode && (
        <div className="flex items-center gap-3 px-4 py-2 border-b border-white/5 flex-shrink-0">
          <div className="flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-violet-400 flex-shrink-0" />
            <span className="text-[11px] text-slate-400">
              <span className="font-semibold text-slate-200">{state.selectedKits.length}</span> kit{state.selectedKits.length !== 1 ? 's' : ''}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-blue-400 flex-shrink-0" />
            <span className="text-[11px] text-slate-400">
              <span className="font-semibold text-slate-200">{state.selectedQaFlows.length}</span> flow{state.selectedQaFlows.length !== 1 ? 's' : ''}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 flex-shrink-0" />
            <span className="text-[11px] text-slate-400">
              <span className="font-semibold text-slate-200">{state.selectedViews.length}</span> view{state.selectedViews.length !== 1 ? 's' : ''}
            </span>
          </div>
        </div>
      )}

      {/* ── Quick actions (kit mode only) ─────────────────────────────── */}
      {hasData && !isFileMode && (
        <div className="flex-shrink-0 border-b border-white/5">
          <button onClick={() => setQaOpen(o => !o)}
            className="w-full flex items-center justify-between px-4 py-2 text-xs font-semibold text-slate-400 hover:text-white hover:bg-white/5 transition-colors">
            <span className="flex items-center gap-1.5">
              <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
              </svg>
              Quick Actions
            </span>
            <svg className={`w-3 h-3 transition-transform ${qaOpen ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
            </svg>
          </button>

          {qaOpen && (
            <div className="px-3 pb-3 space-y-2.5">
              <div>
                <p className="text-[10px] text-slate-600 font-semibold uppercase tracking-widest mb-1.5">Kits</p>
                <div className="flex flex-wrap gap-1.5">
                  <button onClick={doSelectAllKits} className="qa-btn qa-btn-green">All Kits</button>
                  <button onClick={doClearKits}     className="qa-btn qa-btn-red">Clear Kits</button>
                </div>
              </div>
              <div>
                <p className="text-[10px] text-slate-600 font-semibold uppercase tracking-widest mb-1.5">QA Flows</p>
                <div className="flex flex-wrap gap-1.5">
                  <button onClick={doAllFlows}     className="qa-btn qa-btn-green">All Flows</button>
                  <button onClick={doMinimalFlows} className="qa-btn qa-btn-blue">Minimal</button>
                  <button onClick={doClearFlows}   className="qa-btn qa-btn-red">Clear Flows</button>
                </div>
              </div>
              <div>
                <p className="text-[10px] text-slate-600 font-semibold uppercase tracking-widest mb-1.5">Views</p>
                <div className="flex flex-wrap gap-1.5">
                  <button onClick={doAllViews}   className="qa-btn qa-btn-green">All Views</button>
                  <button onClick={doClearViews} className="qa-btn qa-btn-red">Clear Views</button>
                </div>
              </div>
              <KitFlowForm applyActions={applyAIActions} addSystemMsg={addSystemMsg} />
            </div>
          )}
        </div>
      )}

      {/* ── Messages ──────────────────────────────────────────────────── */}
      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-3">
        {messages.map((msg, i) => {
          if (msg.role === 'system') {
            return (
              <div key={i} className="flex justify-center">
                <span className="text-[10px] text-slate-500 bg-white/4 border border-white/5 px-3 py-1 rounded-full">
                  ✓ {msg.content}
                </span>
              </div>
            )
          }
          return (
            <div key={i} className={`flex gap-2 ${msg.role === 'user' ? 'flex-row-reverse' : ''}`}>
              {msg.role === 'assistant' && (
                <div className="w-6 h-6 rounded-full bg-violet-600 flex items-center justify-center flex-shrink-0 mt-0.5">
                  <svg className="w-3 h-3 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                      d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
                  </svg>
                </div>
              )}
              <div className="max-w-[85%] flex flex-col gap-1.5">
                <div className={`rounded-xl px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap ${
                  msg.role === 'user'
                    ? 'bg-violet-600 text-white rounded-tr-sm'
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
                    <span className="inline-block w-0.5 h-3 bg-violet-400 ml-0.5 animate-pulse align-middle" />
                  )}
                </div>
                {msg.appliedActions && msg.appliedActions.length > 0 && (
                  <div className="flex flex-wrap gap-1 ml-0.5">
                    {msg.appliedActions.map((line, j) => {
                      const isAdd = line.startsWith('+'); const isRem = line.startsWith('-')
                      return (
                        <span key={j} className={`inline-flex items-center gap-1 text-[10px] font-medium px-2 py-0.5 rounded-full border ${
                          isAdd ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                               : isRem ? 'bg-red-500/10 border-red-500/30 text-red-400'
                               : 'bg-blue-500/10 border-blue-500/30 text-blue-400'
                        }`}>
                          {isAdd ? '✓' : isRem ? '✕' : '⟳'} {line.replace(/^[+\-] /, '')}
                        </span>
                      )
                    })}
                  </div>
                )}
              </div>
            </div>
          )
        })}
        <div ref={bottomRef} />
      </div>

      {/* ── Quick prompts ─────────────────────────────────────────────── */}
      {!streaming && available && (
        <div className="px-3 pb-2 flex-shrink-0 flex flex-wrap gap-1.5">
          {quickPrompts.map(q => (
            <button key={q.label} onClick={() => sendMessage(q.prompt)}
              className={`text-xs border rounded-full px-2.5 py-1 transition-all ${
                isFileMode
                  ? 'bg-blue-500/10 hover:bg-blue-500/20 text-blue-400 hover:text-blue-200 border-blue-500/20'
                  : 'bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white border-white/10'
              }`}>
              {q.label}
            </button>
          ))}
        </div>
      )}

      {/* ── Heavy-tier in-flight banner ──────────────────────────────── */}
      {streaming && activeTier === 'heavy' && (
        <div className="mx-3 mb-2 flex-shrink-0 flex items-center gap-2 bg-amber-500/10 border border-amber-500/25 rounded-lg px-3 py-1.5">
          <span className="w-3 h-3 border-2 border-amber-400 border-t-transparent rounded-full animate-spin" />
          <p className="text-[11px] text-amber-300">Using larger model — this may take ~30s</p>
        </div>
      )}

      {/* ── Input ─────────────────────────────────────────────────────── */}
      <div className="px-3 pb-3 flex-shrink-0">
        <div className="flex items-end gap-2 bg-white/5 border border-white/10 rounded-xl px-3 py-2 focus-within:border-violet-500/50 transition-colors">
          <textarea
            rows={1}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={handleKey}
            disabled={streaming || !available}
            placeholder={available ? 'Ask or request changes… (Enter to send)' : 'Ollama not available'}
            className="flex-1 bg-transparent text-slate-200 text-xs placeholder-slate-600 resize-none focus:outline-none min-h-[20px] max-h-24"
            style={{ lineHeight: '1.4' }}
          />
          {!isFileMode && (
            <button
              onClick={() => setForceHeavy(o => !o)}
              disabled={streaming || !available}
              title={forceHeavy ? 'Heavy model on for next turn' : 'Use larger model on next turn (slow)'}
              className={`w-7 h-7 flex items-center justify-center rounded-lg transition-all flex-shrink-0 ${
                forceHeavy
                  ? 'bg-amber-500/30 text-amber-300 ring-1 ring-amber-400/50'
                  : 'bg-white/5 hover:bg-white/10 text-slate-500 hover:text-slate-300'
              }`}
            >
              {/* Brain glyph (reused from header heuristic — slightly smaller) */}
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                  d="M12 6v.01M12 12v.01M12 18v.01M5 12h14M7 7l10 10M17 7L7 17" />
              </svg>
            </button>
          )}
          <button
            onClick={() => sendMessage(input)}
            disabled={!input.trim() || streaming || !available}
            className="w-7 h-7 flex items-center justify-center rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-30 disabled:cursor-not-allowed transition-all flex-shrink-0"
          >
            {streaming
              ? <span className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin" />
              : <svg className="w-3.5 h-3.5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
                </svg>
            }
          </button>
        </div>
        <p className="text-slate-700 text-xs mt-1.5 text-center">
          {forceHeavy
            ? 'Next turn will use the larger (slower) model'
            : 'Shift+Enter for newline · powered by Ollama'}
        </p>
      </div>
      </>}
    </div>
  )
}
