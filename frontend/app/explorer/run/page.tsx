'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import Link from 'next/link'
import { useApp } from '@/lib/store'
import { apiGetRunToken, apiSaveRunToken, apiDeleteRunToken, apiCheckAlive, apiSubmitRun, apiGetRun } from '@/lib/api'

// ── Types ──────────────────────────────────────────────────────────────────

type AliveResult = { ok: boolean; status_code: number | null; message: string }
type TokenInfo   = { token: string | null; command: string; system_host: string }
type RunStatus   = 'submitted' | 'running' | 'done' | 'failed'

interface ActiveRun {
  run_id: number
  kit_count: number
  flow_count: number
  status: RunStatus
}

// ── Small helpers ──────────────────────────────────────────────────────────

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      onClick={() => { navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500) }}
      className="ml-2 px-2 py-0.5 rounded text-xs font-medium border border-white/10 text-slate-400 hover:text-white hover:border-white/20 transition-colors flex-shrink-0"
    >
      {copied ? 'Copied' : 'Copy'}
    </button>
  )
}

function Badge({ status }: { status: RunStatus }) {
  const cfg: Record<RunStatus, { label: string; cls: string }> = {
    submitted: { label: 'Submitted',  cls: 'bg-blue-500/15 text-blue-400 border-blue-500/20' },
    running:   { label: 'Running…',   cls: 'bg-amber-500/15 text-amber-400 border-amber-500/20' },
    done:      { label: 'Done',       cls: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/20' },
    failed:    { label: 'Failed',     cls: 'bg-red-500/15 text-red-400 border-red-500/20' },
  }
  const { label, cls } = cfg[status]
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full border ${cls}`}>
      {(status === 'running' || status === 'submitted') && (
        <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse" />
      )}
      {label}
    </span>
  )
}

// ── Section: token setup ───────────────────────────────────────────────────

function TokenSetup({ command, onSaved }: { command: string; onSaved: () => void }) {
  const [input, setInput]     = useState('')
  const [saving, setSaving]   = useState(false)
  const [error, setError]     = useState('')

  async function save() {
    if (!input.trim()) return
    setSaving(true); setError('')
    try { await apiSaveRunToken(input.trim()); onSaved() }
    catch (e: unknown) { setError(e instanceof Error ? e.message : 'Failed to save') }
    finally { setSaving(false) }
  }

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-4 flex items-start gap-3">
        <div className="w-8 h-8 rounded-lg bg-amber-500/15 flex items-center justify-center flex-shrink-0">
          <svg className="w-4 h-4 text-amber-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
          </svg>
        </div>
        <div>
          <p className="text-amber-400 font-semibold text-sm">Token required</p>
          <p className="text-slate-400 text-xs mt-0.5">Run the command below to generate a personal access token, then paste it here.</p>
        </div>
      </div>

      <div>
        <p className="text-xs font-semibold text-slate-500 uppercase tracking-widest mb-2">Step 1 — Generate</p>
        <div className="flex items-center gap-2 rounded-lg bg-slate-900 border border-white/8 px-4 py-3">
          <span className="text-emerald-400 text-xs font-mono select-none">$</span>
          <span className="flex-1 font-mono text-sm text-slate-200">{command}</span>
          <CopyButton text={command} />
        </div>
      </div>

      <div>
        <p className="text-xs font-semibold text-slate-500 uppercase tracking-widest mb-2">Step 2 — Paste token</p>
        <textarea
          value={input} onChange={e => setInput(e.target.value)}
          placeholder="Paste your token here…" rows={3}
          className="w-full rounded-lg bg-slate-900 border border-white/8 text-slate-200 text-xs font-mono px-3 py-2.5 placeholder-slate-600 focus:outline-none focus:border-blue-500/50 resize-none"
        />
        {error && <p className="text-red-400 text-xs mt-1">{error}</p>}
        <button
          onClick={save} disabled={saving || !input.trim()}
          className="mt-2 flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium transition-colors disabled:opacity-50"
        >
          {saving && <span className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />}
          Save Token
        </button>
      </div>
    </div>
  )
}

// ── Section: selection summary ─────────────────────────────────────────────

function SelectionSummary() {
  const { state } = useApp()
  const kitCount  = state.selectedKits.length
  const flowCount = state.selectedKits.reduce((s, k) => s + k.selected_flows.length, 0)
  const viewCount = state.selectedViews.length

  const byType: Record<string, number> = {}
  for (const k of state.selectedKits) byType[k.type] = (byType[k.type] ?? 0) + 1

  return (
    <div className="rounded-xl border border-white/8 bg-white/[0.02] p-5 space-y-4">
      <p className="text-xs font-semibold text-slate-500 uppercase tracking-widest">What will be submitted</p>

      <div className="grid grid-cols-3 gap-3">
        {[
          { label: 'Kits',  value: kitCount },
          { label: 'Flow calls', value: flowCount },
          { label: 'Views', value: viewCount },
        ].map(({ label, value }) => (
          <div key={label} className="rounded-lg bg-white/5 border border-white/8 px-3 py-2.5 text-center">
            <p className="text-xl font-bold text-white">{value}</p>
            <p className="text-[10px] text-slate-500 mt-0.5">{label}</p>
          </div>
        ))}
      </div>

      {Object.keys(byType).length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {Object.entries(byType).map(([type, count]) => (
            <span key={type} className="text-[10px] font-mono bg-blue-500/10 border border-blue-500/20 text-blue-400 px-2 py-0.5 rounded">
              {type} × {count}
            </span>
          ))}
        </div>
      )}

      {state.selectedQaFlows.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {state.selectedQaFlows.map(f => (
            <span key={f} className="text-[10px] font-mono bg-violet-500/10 border border-violet-500/20 text-violet-400 px-2 py-0.5 rounded">
              {f}
            </span>
          ))}
        </div>
      )}

      {state.releasePath && (
        <p className="text-[10px] text-slate-600 font-mono truncate" title={state.releasePath}>
          {state.releasePath}
        </p>
      )}
    </div>
  )
}

// ── Section: active run card ───────────────────────────────────────────────

function RunCard({ run, projectId }: { run: ActiveRun; projectId: number | null }) {
  const isDone = run.status === 'done' || run.status === 'failed'
  return (
    <div className="rounded-xl border border-white/10 bg-white/[0.03] p-5 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-white font-semibold text-sm">Run #{run.run_id}</p>
          <p className="text-slate-500 text-xs mt-0.5">
            {run.kit_count} kit{run.kit_count !== 1 ? 's' : ''} · {run.flow_count} flow call{run.flow_count !== 1 ? 's' : ''}
          </p>
        </div>
        <Badge status={run.status} />
      </div>

      {!isDone && (
        <div className="w-full h-1 rounded-full bg-white/5 overflow-hidden">
          <div
            className={`h-full rounded-full transition-all duration-1000 ${
              run.status === 'submitted' ? 'w-1/4 bg-blue-500' : 'w-3/4 bg-amber-500'
            } animate-pulse`}
          />
        </div>
      )}

      {isDone && run.status === 'done' && (
        <div className="flex items-center gap-2 text-emerald-400 text-xs font-medium">
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
          Run completed successfully
        </div>
      )}

      {projectId && (
        <Link
          href="/explorer/monitor"
          className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-white transition-colors"
        >
          View in Monitor
          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
          </svg>
        </Link>
      )}
    </div>
  )
}

// ── Main page ──────────────────────────────────────────────────────────────

export default function RunPage() {
  const { state } = useApp()

  const [tokenInfo, setTokenInfo]     = useState<TokenInfo | null>(null)
  const [loadingToken, setLoadingToken] = useState(true)
  const [aliveResult, setAliveResult] = useState<AliveResult | null>(null)
  const [checking, setChecking]       = useState(false)
  const [submitting, setSubmitting]   = useState(false)
  const [submitError, setSubmitError] = useState('')
  const [activeRun, setActiveRun]     = useState<ActiveRun | null>(null)
  const [showUpdateToken, setShowUpdateToken] = useState(false)
  const [deletingToken, setDeletingToken]     = useState(false)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)

  // ── Token load ────────────────────────────────────────────────────────

  const loadToken = useCallback(async () => {
    try {
      const info = await apiGetRunToken()
      setTokenInfo(info)
    } catch {
      setTokenInfo({ token: null, command: 'quest token', system_host: '' })
    } finally {
      setLoadingToken(false)
    }
  }, [])

  useEffect(() => { loadToken() }, [loadToken])

  // ── Run polling ───────────────────────────────────────────────────────

  useEffect(() => {
    if (!activeRun || activeRun.status === 'done' || activeRun.status === 'failed') {
      if (pollRef.current) clearInterval(pollRef.current)
      return
    }
    pollRef.current = setInterval(async () => {
      try {
        const data = await apiGetRun(activeRun.run_id)
        const statuses = Object.values(data.status_data as Record<string, Record<string, string>>)
          .flatMap(f => Object.values(f))
        let overall: RunStatus = 'submitted'
        if (statuses.every(s => s === 'done')) overall = 'done'
        else if (statuses.some(s => s === 'running')) overall = 'running'
        else if (statuses.some(s => s === 'failed')) overall = 'failed'
        setActiveRun(r => r ? { ...r, status: overall } : r)
      } catch { /* network hiccup – keep polling */ }
    }, 2000)
    return () => { if (pollRef.current) clearInterval(pollRef.current) }
  }, [activeRun])

  // ── Alive check ───────────────────────────────────────────────────────

  async function checkAlive() {
    setChecking(true); setAliveResult(null)
    try { setAliveResult(await apiCheckAlive()) }
    catch (e: unknown) { setAliveResult({ ok: false, status_code: null, message: e instanceof Error ? e.message : 'Check failed' }) }
    finally { setChecking(false) }
  }

  // ── Submit ─────────────────────────────────────────────────────────────

  async function handleSubmit() {
    if (!state.projectId) { setSubmitError('No project selected. Please start from the Projects page.'); return }
    if (state.selectedKits.length === 0) { setSubmitError('No kits selected.'); return }

    setSubmitting(true); setSubmitError('')
    try {
      const result = await apiSubmitRun({
        project_id:       state.projectId,
        release_path:     state.releasePath,
        selected_kits:    state.selectedKits.map(k => ({ name: k.name, type: k.type, selected_flows: k.selected_flows })),
        selected_views:   state.selectedViews,
        selected_qa_flows: state.selectedQaFlows,
        flow_paths:       state.flowPaths,
        project_details:  state.projectDetails as unknown as Record<string, string>,
        pvt_list_checker: state.pvtListChecker as unknown as Record<string, string>,
        lsf_config:       state.lsfConfig,
      })
      setActiveRun({ run_id: result.run_id, kit_count: result.kit_count, flow_count: result.flow_count, status: 'submitted' })
    } catch (e: unknown) {
      setSubmitError(e instanceof Error ? e.message : 'Submit failed')
    } finally {
      setSubmitting(false)
    }
  }

  // ── Delete token ──────────────────────────────────────────────────────

  async function deleteToken() {
    setDeletingToken(true)
    try { await apiDeleteRunToken(); setAliveResult(null); setShowUpdateToken(false); await loadToken() }
    finally { setDeletingToken(false) }
  }

  // ── Render ────────────────────────────────────────────────────────────

  if (loadingToken) {
    return (
      <div className="p-8 flex items-center gap-3 text-slate-500 text-sm">
        <span className="w-4 h-4 border-2 border-slate-600 border-t-slate-400 rounded-full animate-spin" />
        Loading…
      </div>
    )
  }

  const hasToken = !!tokenInfo?.token

  return (
    <div className="p-8 max-w-2xl space-y-8">

      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold text-slate-800 mb-1">Run</h1>
        <p className="text-slate-500 text-sm">Verify the system, then submit your selection for processing.</p>
      </div>

      {/* ── Step 1: Token ─────────────────────────────────────────────── */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <span className="w-5 h-5 rounded-full bg-slate-200 text-slate-600 text-[10px] font-bold flex items-center justify-center flex-shrink-0">1</span>
          <p className="text-sm font-semibold text-slate-700">Access Token</p>
          {hasToken && <span className="ml-auto text-[10px] font-semibold text-emerald-600 uppercase tracking-widest">Configured</span>}
        </div>

        {!hasToken
          ? <TokenSetup command={tokenInfo?.command ?? 'quest token'} onSaved={loadToken} />
          : (
            <div className="rounded-xl border border-white/8 bg-white/[0.02] px-4 py-3 flex items-center gap-3">
              <div className="w-2 h-2 rounded-full bg-emerald-400 flex-shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="text-xs text-slate-400 font-medium">Token saved</p>
                <p className="text-[10px] text-slate-600 font-mono truncate">
                  {tokenInfo!.token!.slice(0, 8)}{'•'.repeat(12)}
                </p>
              </div>
              <div className="flex gap-1.5">
                <button onClick={() => setShowUpdateToken(v => !v)} className="text-xs text-slate-500 hover:text-white transition-colors px-2 py-1 rounded hover:bg-white/5">Update</button>
                <button onClick={deleteToken} disabled={deletingToken} className="text-xs text-slate-500 hover:text-red-400 transition-colors px-2 py-1 rounded hover:bg-red-500/10 disabled:opacity-50">
                  {deletingToken ? 'Removing…' : 'Remove'}
                </button>
              </div>
            </div>
          )
        }

        {showUpdateToken && hasToken && (
          <TokenSetup command={tokenInfo?.command ?? 'quest token'} onSaved={() => { loadToken(); setShowUpdateToken(false); setAliveResult(null) }} />
        )}
      </section>

      {/* ── Step 2: System check ──────────────────────────────────────── */}
      {hasToken && (
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <span className="w-5 h-5 rounded-full bg-slate-200 text-slate-600 text-[10px] font-bold flex items-center justify-center flex-shrink-0">2</span>
            <p className="text-sm font-semibold text-slate-700">System Check</p>
            {tokenInfo?.system_host && (
              <span className="ml-auto text-[10px] font-mono text-slate-400">{tokenInfo.system_host}/alive</span>
            )}
          </div>

          {!aliveResult ? (
            <button
              onClick={checkAlive} disabled={checking}
              className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white text-sm font-medium transition-colors disabled:opacity-60"
            >
              {checking
                ? <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                : <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
              }
              {checking ? 'Checking…' : 'Check System Availability'}
            </button>
          ) : (
            <div className={`rounded-xl border p-4 flex items-center gap-4 ${aliveResult.ok ? 'bg-emerald-500/5 border-emerald-500/20' : 'bg-red-500/5 border-red-500/20'}`}>
              <div className={`w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 ${aliveResult.ok ? 'bg-emerald-500/15' : 'bg-red-500/15'}`}>
                {aliveResult.ok
                  ? <svg className="w-4 h-4 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" /></svg>
                  : <svg className="w-4 h-4 text-red-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                }
              </div>
              <div className="flex-1 min-w-0">
                <p className={`text-sm font-semibold ${aliveResult.ok ? 'text-emerald-400' : 'text-red-400'}`}>
                  {aliveResult.ok ? 'System Available' : 'System Unavailable'}
                </p>
                <p className="text-slate-500 text-xs">{aliveResult.message}</p>
              </div>
              <button
                onClick={checkAlive} disabled={checking}
                className="flex-shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white border border-white/10 transition-all"
              >
                <svg className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                </svg>
                Re-check
              </button>
            </div>
          )}
        </section>
      )}

      {/* ── Step 3: Submit ────────────────────────────────────────────── */}
      {hasToken && aliveResult?.ok && !activeRun && (
        <section className="space-y-4">
          <div className="flex items-center gap-2">
            <span className="w-5 h-5 rounded-full bg-slate-200 text-slate-600 text-[10px] font-bold flex items-center justify-center flex-shrink-0">3</span>
            <p className="text-sm font-semibold text-slate-700">Submit</p>
          </div>

          {state.selectedKits.length === 0 ? (
            <div className="rounded-xl border border-white/8 bg-white/[0.02] p-5 text-center">
              <p className="text-slate-500 text-sm">No kits selected.</p>
              <p className="text-slate-600 text-xs mt-1">Go to the Kit page and select kits first.</p>
            </div>
          ) : (
            <>
              <SelectionSummary />
              {submitError && <p className="text-red-400 text-xs">{submitError}</p>}
              <button
                onClick={handleSubmit} disabled={submitting}
                className="flex items-center gap-2.5 px-6 py-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-sm transition-colors disabled:opacity-60 shadow-lg shadow-blue-600/20"
              >
                {submitting
                  ? <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  : <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                }
                {submitting ? 'Submitting…' : 'Submit Run'}
              </button>
            </>
          )}
        </section>
      )}

      {/* ── Step 4: Run status ────────────────────────────────────────── */}
      {activeRun && (
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <span className="w-5 h-5 rounded-full bg-blue-600 text-white text-[10px] font-bold flex items-center justify-center flex-shrink-0">✓</span>
            <p className="text-sm font-semibold text-slate-700">Run Status</p>
          </div>
          <RunCard run={activeRun} projectId={state.projectId} />
          {(activeRun.status === 'done' || activeRun.status === 'failed') && (
            <button
              onClick={() => { setActiveRun(null); setAliveResult(null) }}
              className="text-xs text-slate-500 hover:text-slate-700 transition-colors"
            >
              ← Start a new run
            </button>
          )}
        </section>
      )}

    </div>
  )
}
