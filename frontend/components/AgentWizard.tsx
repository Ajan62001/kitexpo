'use client'

import { useEffect, useRef, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { useApp } from '@/lib/store'
import { applyActions } from '@/lib/agent/dispatcher'
import { buildAgentStatePayload } from '@/lib/agent/buildState'
import { apiAgentSuggest } from '@/lib/api'
import {
  WIZARD_STEPS,
  findActiveStep,
  progressFor,
  type WizardStep,
} from '@/lib/agent/wizard'
import type { AgentAction } from '@/lib/agent/grammar'

// Active assist mode: walks the user through the project setup step by step.
// Reads AppState to decide what's incomplete. Each step has its own page —
// the wizard navigates there automatically when the user advances.

export default function AgentWizard() {
  const { state, dispatch } = useApp()
  const router = useRouter()
  const pathname = usePathname()

  const [input, setInput] = useState('')
  const [statusMsg, setStatusMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // Allow user to "skip" a step temporarily — we hide it for this session only.
  const [skipped, setSkipped] = useState<Set<string>>(new Set())

  const stateRef = useRef(state)
  stateRef.current = state

  // Pick the active step (first incomplete + not skipped).
  const activeStep: WizardStep = pickStep(state, skipped)
  const progress = progressFor(state)

  // Auto-navigate to the step's page on entry, but only if we're already
  // somewhere in /explorer/. Don't yank the user mid-task on other pages.
  useEffect(() => {
    if (!pathname) return
    if (!pathname.startsWith('/explorer/')) return
    const target = `/explorer/${activeStep.page}`
    if (pathname !== target) router.push(target)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeStep.id])

  // Reset input when step changes.
  useEffect(() => {
    setInput('')
    setError('')
    setStatusMsg('')
  }, [activeStep.id])

  function buildSurface() {
    return {
      dispatch,
      getState: () => stateRef.current,
      navigate: (p: string) => router.push(p),
      notify: (msg: string) => setStatusMsg(msg),
      notifyError: (msg: string) => setError(msg),
    }
  }

  async function runActions(actions: AgentAction[]) {
    if (actions.length === 0) return
    setBusy(true)
    setError('')
    setStatusMsg('')
    try {
      const result = await applyActions(actions, buildSurface())
      if (result.skipped.length > 0 && result.applied.length === 0) {
        setError(result.skipped.map((s) => s.reason).join(' · '))
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'failed')
    } finally {
      setBusy(false)
    }
  }

  async function submitFreeText() {
    const text = input.trim()
    if (!text || busy) return

    // 1. Step's own free-text handler (deterministic)
    if (activeStep.acceptFreeText) {
      const actions = activeStep.acceptFreeText(text, stateRef.current)
      if (actions.length > 0) {
        setInput('')
        await runActions(actions)
        return
      }
    }

    // 2. Fall back to the rules-only suggest endpoint
    setBusy(true)
    setError('')
    try {
      const resp = await apiAgentSuggest({
        page: activeStep.page,
        state: buildAgentStatePayload(stateRef.current),
        user_message: text,
      })
      const actions = resp.actions as unknown as AgentAction[]
      if (actions.length === 0) {
        setError("I couldn't parse that. Try the quick picks above or rephrase.")
        return
      }
      setInput('')
      await runActions(actions)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'failed')
    } finally {
      setBusy(false)
    }
  }

  function skipStep() {
    setSkipped((s) => {
      const next = new Set(s)
      next.add(activeStep.id)
      return next
    })
    setStatusMsg(`Skipped: ${activeStep.title}`)
  }

  function unskipAll() {
    setSkipped(new Set())
  }

  function jumpToStep(stepId: string) {
    // Re-include this step regardless of complete status by removing from skipped.
    setSkipped((s) => {
      const next = new Set(s)
      next.delete(stepId)
      return next
    })
    const step = WIZARD_STEPS.find((s) => s.id === stepId)
    if (step) router.push(`/explorer/${step.page}`)
  }

  const quickPicks = activeStep.quickPicks(state)

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* ── Progress strip ─────────────────────────────────────────── */}
      <div className="px-4 pt-3 pb-2 border-b border-white/5 flex-shrink-0">
        <div className="flex items-center justify-between mb-1.5">
          <p className="text-xs font-semibold text-white">Guided setup</p>
          <p className="text-[10px] text-slate-500">{progress.done} of {progress.total} done</p>
        </div>
        <div className="h-1 bg-white/5 rounded-full overflow-hidden">
          <div
            className="h-full bg-violet-500 transition-all duration-300"
            style={{ width: `${(progress.done / progress.total) * 100}%` }}
          />
        </div>
      </div>

      {/* ── Step list (clickable) ──────────────────────────────────── */}
      <div className="flex-shrink-0 px-3 py-2 border-b border-white/5 flex flex-wrap gap-1.5">
        {WIZARD_STEPS.filter((s) => !s.alwaysShow).map((step) => {
          const done = step.isComplete(state)
          const active = step.id === activeStep.id
          const isSkipped = skipped.has(step.id)
          return (
            <button
              key={step.id}
              onClick={() => jumpToStep(step.id)}
              className={`text-[10px] px-2 py-0.5 rounded-full border transition-all ${
                active
                  ? 'bg-violet-600 border-violet-400 text-white'
                  : isSkipped
                    ? 'bg-white/5 border-white/10 text-slate-600 line-through'
                    : done
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                      : 'bg-white/5 border-white/10 text-slate-500 hover:text-slate-300'
              }`}
            >
              {done && !isSkipped && !active && '✓ '}
              {step.title}
            </button>
          )
        })}
      </div>

      {/* ── Active step body ───────────────────────────────────────── */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3">
        <div>
          <p className="text-[10px] uppercase tracking-widest text-violet-400 font-semibold mb-1">
            Step {Math.min(progress.done + 1, progress.total + 1)}: {activeStep.title}
          </p>
          <p className="text-sm text-white">{activeStep.description(state)}</p>
        </div>

        <p className="text-xs text-slate-300 leading-relaxed">{activeStep.questionText(state)}</p>

        {/* Quick picks */}
        {quickPicks.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {quickPicks.map((p, i) => (
              <button
                key={i}
                onClick={() => runActions(p.actions)}
                disabled={busy}
                className="text-xs px-3 py-1.5 rounded-full bg-violet-500/15 border border-violet-500/30 text-violet-200 hover:bg-violet-500/25 hover:text-white disabled:opacity-40 transition-colors"
              >
                {p.label}
              </button>
            ))}
          </div>
        )}

        {/* Free text */}
        {activeStep.acceptsFreeText && (
          <div className="space-y-1.5">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') submitFreeText() }}
              placeholder={activeStep.inputPlaceholder?.(state) ?? 'Type your answer…'}
              disabled={busy}
              className="w-full bg-white/5 border border-white/10 text-slate-200 text-xs rounded-lg px-3 py-2 placeholder-slate-600 focus:outline-none focus:border-violet-500/50 disabled:opacity-50"
            />
            <div className="flex gap-1.5">
              <button
                onClick={submitFreeText}
                disabled={!input.trim() || busy}
                className="flex-1 text-xs font-semibold bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-white rounded-lg py-1.5 transition-colors"
              >
                {busy ? 'Working…' : 'Apply'}
              </button>
              <button
                onClick={skipStep}
                disabled={busy}
                className="text-xs text-slate-500 hover:text-slate-300 px-3 disabled:opacity-40"
              >
                Skip
              </button>
            </div>
          </div>
        )}

        {/* Status / errors */}
        {statusMsg && (
          <p className="text-[11px] text-emerald-400 bg-emerald-500/5 border border-emerald-500/20 rounded px-2.5 py-1.5">
            ✓ {statusMsg}
          </p>
        )}
        {error && (
          <p className="text-[11px] text-red-400 bg-red-500/5 border border-red-500/20 rounded px-2.5 py-1.5">
            {error}
          </p>
        )}

        {skipped.size > 0 && (
          <button
            onClick={unskipAll}
            className="text-[10px] text-slate-500 hover:text-slate-300 underline"
          >
            Restore {skipped.size} skipped step(s)
          </button>
        )}
      </div>
    </div>
  )
}


function pickStep(state: ReturnType<typeof useApp>['state'], skipped: Set<string>): WizardStep {
  for (const step of WIZARD_STEPS) {
    if (step.alwaysShow) continue
    if (skipped.has(step.id)) continue
    if (!step.isComplete(state)) return step
  }
  // Everything complete (or skipped) → show submit.
  return WIZARD_STEPS.find((s) => s.alwaysShow) ?? findActiveStep(state)
}
