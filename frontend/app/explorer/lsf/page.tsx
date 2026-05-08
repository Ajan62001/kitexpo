'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { useApp, buildOutputFlows } from '@/lib/store'
import { apiDownloadJson, apiCreateRun } from '@/lib/api'
import { useSaveProject } from '@/lib/useSaveProject'

const QUEUE_OPTIONS = ['normal', 'short', 'long', 'priority', 'gpu']
const FLOW_LIMIT_KEYS = ['DATASHEETCHECKER', 'NDM_GENERATION', 'CROSSFIRE', 'RUNCV', 'VALKIT', 'VVK']

export default function LsfPage() {
  const { state, dispatch } = useApp()
  const router = useRouter()
  const [downloading, setDownloading] = useState(false)
  const [error, setError] = useState('')
  const { save, saving, saveError } = useSaveProject()

  const lsf = state.lsfConfig
  const p = state.projectDetails
  const pvt = state.pvtListChecker

  function updateQueue(queue: string) {
    const queues = lsf.queues.includes(queue)
      ? lsf.queues.filter(q => q !== queue)
      : [...lsf.queues, queue]
    dispatch({ type: 'SET_LSF', payload: { queues } })
  }

  function updateLimit(flow: string, val: string) {
    const n = parseInt(val, 10)
    if (!isNaN(n) && n >= 0) {
      dispatch({ type: 'SET_LSF_LIMIT', payload: { flow, limit: n } })
    }
  }

  async function handleDownload() {
    if (state.selectedKits.length === 0) {
      setError('No kits selected. Please select kits on the Kit page first.')
      return
    }
    if (!state.releasePath) {
      setError('No release path. Please search for a release path on the Kit page first.')
      return
    }

    setDownloading(true)
    setError('')

    try {
      const kitsOutput: Record<string, string[]> = {}
      for (const kit of state.selectedKits) {
        kitsOutput[kit.name] = buildOutputFlows(kit, state.flowPaths)
      }

      const releaseDate = p.release_date ? p.release_date.replace(/-/g, '') : ''

      const projectDetails: Record<string, string> = {
        TECH: p.tech,
        TECH_TYPE: p.tech_type,
        CUSTOMER: p.customer,
        TARGETED_CUSTOMER: p.targeted_customer,
        RELEASE_DATE: releaseDate,
        DK_VERSION: p.dk_version,
        JIRA_NUMBER: p.jira_number,
        JIRA_URL: p.jira_url,
        DELETE_DATA: p.delete_data,
      }
      if (p.scope_file) projectDetails.SCOPE_FILE = p.scope_file
      if (p.sc_common_dk_path) projectDetails.SC_COMMON_DK_PATH = p.sc_common_dk_path

      const parallelLimits: Record<string, number> = {}
      for (const flow of state.selectedQaFlows) {
        const limit = lsf.parallel_job_limits[flow]
        if (limit !== undefined) {
          parallelLimits[flow] = limit
        }
      }
      for (const flow of ['DATASHEETCHECKER', 'NDM_GENERATION']) {
        if (state.selectedQaFlows.includes(flow) && !(flow in parallelLimits)) {
          parallelLimits[flow] = lsf.parallel_job_limits[flow] ?? 1
        }
      }

      const runController = {
        LSF_QUEUES: lsf.queues,
        PARALLEL_JOB_LIMIT: parallelLimits,
      }

      const hasPvt = Object.values(pvt).some(v => v.trim() !== '')
      const pvtPayload = hasPvt
        ? {
            excel: pvt.excel,
            exclude: pvt.exclude,
            lib_list: pvt.lib_list,
            target: pvt.target,
            model_path: pvt.model_path,
          }
        : undefined

      await apiDownloadJson({
        release_path: state.releasePath,
        views: state.selectedViews,
        kits: kitsOutput,
        project_details: projectDetails,
        pvt_list_checker: pvtPayload,
        run_controller: runController,
      })

      // Silently create a run record for monitoring
      if (state.projectId && p.run_job_path) {
        const kitsFlows: Record<string, string[]> = {}
        for (const kit of state.selectedKits) {
          kitsFlows[kit.name] = kit.selected_flows
        }
        apiCreateRun(state.projectId, { run_job_path: p.run_job_path, kits_flows: kitsFlows }).catch(() => {})
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Download failed')
    } finally {
      setDownloading(false)
    }
  }

  return (
    <div className="p-8 max-w-2xl">
      {/* ── Page header ───────────────────────────────────────────────── */}
      <div className="mb-7">
        <h1 className="text-2xl font-bold text-gray-900">LSF Configuration</h1>
        <p className="text-sm text-gray-500 mt-0.5">Configure LSF queues and parallel job limits</p>
      </div>

      <div className="space-y-5">

        {/* ── Queue selection ───────────────────────────────────────────── */}
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
          <div className="px-6 py-4 border-b border-gray-100">
            <p className="section-label">LSF Queue</p>
          </div>
          <div className="px-6 py-5">
            <div className="inline-flex flex-wrap gap-2 bg-gray-50 border border-gray-200 rounded-xl p-1.5">
              {QUEUE_OPTIONS.map(q => (
                <button
                  key={q}
                  onClick={() => updateQueue(q)}
                  className={`px-4 py-2 rounded-lg text-sm font-semibold transition-all duration-150 ${
                    lsf.queues.includes(q)
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'bg-transparent text-gray-500 hover:bg-white hover:text-gray-800 hover:shadow-sm'
                  }`}
                >
                  {q.charAt(0).toUpperCase() + q.slice(1)}
                </button>
              ))}
            </div>
            {lsf.queues.length === 0 && (
              <p className="text-xs text-amber-600 mt-3 flex items-center gap-1.5">
                <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 20 20">
                  <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                </svg>
                Select at least one queue.
              </p>
            )}
          </div>
        </div>

        {/* ── Parallel Job Limits ───────────────────────────────────────── */}
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
          <div className="px-6 py-4 border-b border-gray-100">
            <p className="section-label">Parallel Job Limits</p>
          </div>
          <div className="px-6 py-5">
            <div className="grid grid-cols-2 gap-3">
              {FLOW_LIMIT_KEYS.map(flow => (
                <div
                  key={flow}
                  className="flex items-center justify-between gap-3 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2.5"
                >
                  <label className="text-sm font-medium text-gray-700 truncate">{flow}</label>
                  <div className="flex items-center border border-gray-300 rounded-lg overflow-hidden bg-white shadow-sm flex-shrink-0">
                    <button
                      type="button"
                      onClick={() => updateLimit(flow, String(Math.max(1, (lsf.parallel_job_limits[flow] ?? 1) - 1)))}
                      className="w-8 h-8 flex items-center justify-center text-gray-500 hover:bg-gray-50 hover:text-gray-800 transition-colors border-r border-gray-200 text-lg leading-none font-medium"
                    >
                      &minus;
                    </button>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={lsf.parallel_job_limits[flow] ?? 1}
                      onChange={e => updateLimit(flow, e.target.value)}
                      className="w-12 text-center text-sm font-semibold text-gray-800 focus:outline-none bg-white py-1.5"
                    />
                    <button
                      type="button"
                      onClick={() => updateLimit(flow, String(Math.min(100, (lsf.parallel_job_limits[flow] ?? 1) + 1)))}
                      className="w-8 h-8 flex items-center justify-center text-gray-500 hover:bg-gray-50 hover:text-gray-800 transition-colors border-l border-gray-200 text-lg leading-none font-medium"
                    >
                      +
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* ── PVT List Checker ─────────────────────────────────────────── */}
        <details className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden group">
          <summary className="flex items-center justify-between px-6 py-4 cursor-pointer select-none hover:bg-gray-50 transition-colors">
            <div className="flex items-center gap-2">
              <p className="section-label">PVT List Checker</p>
              <span className="text-xs text-gray-400 font-normal normal-case tracking-normal">optional</span>
            </div>
            <svg
              className="w-4 h-4 text-gray-400 transition-transform group-open:rotate-180"
              fill="none" stroke="currentColor" viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
            </svg>
          </summary>

          <div className="px-6 pb-5 pt-1 border-t border-gray-100">
            <div className="mt-3 space-y-3">
              {[
                { field: 'excel',      label: 'Expected PVT list (excel)',   placeholder: 'Path to expected pvt list' },
                { field: 'exclude',    label: 'Excludable PVT list',         placeholder: 'Path to excludable pvt list' },
                { field: 'lib_list',   label: 'Library name list',           placeholder: 'Path to library name list' },
                { field: 'target',     label: 'Liberty database dir',        placeholder: 'Path to liberty database dir path' },
                { field: 'model_path', label: 'Model files database dir',    placeholder: 'Path to model files database dir path' },
              ].map(({ field, label, placeholder }) => (
                <div key={field}>
                  <label className="block text-xs font-semibold text-gray-600 mb-1">{label}</label>
                  <input
                    type="text"
                    placeholder={placeholder}
                    value={(state.pvtListChecker as unknown as Record<string, string>)[field]}
                    onChange={e =>
                      dispatch({ type: 'SET_PVT', payload: { [field]: e.target.value } })
                    }
                    className="input-field py-2 text-xs"
                  />
                </div>
              ))}
            </div>
          </div>
        </details>

        {/* ── Summary ──────────────────────────────────────────────────── */}
        <div className="bg-blue-50 border border-blue-100 rounded-xl px-5 py-4 space-y-2">
          <p className="section-label text-blue-500">Summary</p>
          <div className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm text-blue-800">
            <div className="flex items-baseline gap-2">
              <span className="text-blue-400 text-xs font-medium">Release path</span>
            </div>
            <div className="col-span-2 font-mono text-xs text-blue-700 bg-blue-100/60 rounded px-2 py-1 truncate">
              {state.releasePath || <span className="text-blue-300 italic">not set</span>}
            </div>
            <div>
              <span className="text-blue-400 text-xs font-medium">Selected kits</span>
              <p className="font-semibold">{state.selectedKits.length}</p>
            </div>
            <div>
              <span className="text-blue-400 text-xs font-medium">Selected views</span>
              <p className="font-semibold">{state.selectedViews.length}</p>
            </div>
            <div className="col-span-2">
              <span className="text-blue-400 text-xs font-medium">QA flows</span>
              <p className="font-medium text-sm mt-0.5">
                {state.selectedQaFlows.join(', ') || <span className="text-blue-300 italic font-normal">none</span>}
              </p>
            </div>
          </div>
        </div>

        {/* ── Error ─────────────────────────────────────────────────────── */}
        {(error || saveError) && (
          <div className="flex items-start gap-3 bg-red-50 border border-red-200 text-red-700 rounded-xl px-4 py-3 text-sm">
            <svg className="w-4 h-4 mt-0.5 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
              <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
            </svg>
            <span>{error || saveError}</span>
          </div>
        )}

        {/* ── Action buttons ────────────────────────────────────────────── */}
        <div className="flex items-center gap-3 pt-1">
          <button
            onClick={() => router.push('/explorer/project')}
            className="btn-ghost"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
            Back
          </button>

          <button
            onClick={handleDownload}
            disabled={downloading || saving}
            className="btn-secondary"
          >
            {downloading ? (
              <>
                <span className="spinner" />
                Generating&hellip;
              </>
            ) : (
              <>
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                </svg>
                Download Setup JSON
              </>
            )}
          </button>

          <button
            disabled={downloading || saving}
            onClick={async () => {
              const saved = await save()
              if (saved) await handleDownload()
            }}
            className="btn-primary"
          >
            {saving ? (
              <>
                <span className="spinner" />
                Saving&hellip;
              </>
            ) : (
              <>
                Save &amp; Download
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7l5 5m0 0l-5 5m5-5H6" />
                </svg>
              </>
            )}
          </button>
        </div>

      </div>
    </div>
  )
}
