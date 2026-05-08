'use client'

import { useApp } from '@/lib/store'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { useSaveProject } from '@/lib/useSaveProject'

export default function ProjectPage() {
  const { state, dispatch } = useApp()
  const router = useRouter()
  const [saved, setSaved] = useState(false)
  const { save, saving, saveError } = useSaveProject()

  const p = state.projectDetails

  function update(field: string, val: string) {
    dispatch({ type: 'SET_PROJECT', payload: { [field]: val } })
    setSaved(false)
  }

  function handleSave(e: React.FormEvent) {
    e.preventDefault()
    setSaved(true)
    setTimeout(() => setSaved(false), 2000)
  }

  async function handleSaveAndContinue(e: React.FormEvent) {
    e.preventDefault()
    const ok = await save()
    if (ok) {
      setSaved(true)
      router.push('/explorer/lsf')
    }
  }

  return (
    <div className="p-8 max-w-3xl">
      {/* ── Page header ───────────────────────────────────────────────── */}
      <div className="mb-7">
        <h1 className="text-2xl font-bold text-gray-900">Project Details</h1>
        <p className="text-sm text-gray-500 mt-0.5">Configure metadata for this kit configuration run</p>
      </div>

      <form onSubmit={handleSave}>
        <div className="space-y-5">

          {/* ── Basic Info ────────────────────────────────────────────── */}
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100">
              <p className="section-label">Basic Info</p>
            </div>

            <div className="px-6 py-5 space-y-4">
              <div className="grid grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-gray-600 mb-1.5">
                    Tech <span className="text-red-400">*</span>
                  </label>
                  <input
                    type="text"
                    value={p.tech}
                    onChange={e => update('tech', e.target.value)}
                    className="input-field"
                    placeholder="e.g. D7P5T"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-600 mb-1.5">
                    Tech type <span className="text-red-400">*</span>
                  </label>
                  <select
                    value={p.tech_type}
                    onChange={e => update('tech_type', e.target.value)}
                    className="select-field"
                  >
                    <option value="YES">Yes</option>
                    <option value="NO">No</option>
                    <option value="NEW">NEW</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-600 mb-1.5">
                    Customer <span className="text-red-400">*</span>
                  </label>
                  <input
                    type="text"
                    value={p.customer}
                    onChange={e => update('customer', e.target.value)}
                    className="input-field"
                    placeholder="e.g. SEC"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-gray-600 mb-1.5">
                    Target Customer <span className="text-red-400">*</span>
                  </label>
                  <input
                    type="text"
                    value={p.targeted_customer}
                    onChange={e => update('targeted_customer', e.target.value)}
                    className="input-field"
                    placeholder="Enter target customer"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-600 mb-1.5">
                    Delete Data <span className="text-red-400">*</span>
                  </label>
                  <select
                    value={p.delete_data}
                    onChange={e => update('delete_data', e.target.value)}
                    className="select-field"
                  >
                    <option value="NO">No</option>
                    <option value="YES">Yes</option>
                  </select>
                </div>
              </div>
            </div>
          </div>

          {/* ── Release Info ──────────────────────────────────────────── */}
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100">
              <p className="section-label">Release Info</p>
            </div>

            <div className="px-6 py-5 space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-gray-600 mb-1.5">
                    Release date <span className="text-red-400">*</span>
                  </label>
                  <input
                    type="date"
                    value={p.release_date}
                    onChange={e => update('release_date', e.target.value)}
                    className="input-field"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-600 mb-1.5">
                    DK version <span className="text-red-400">*</span>
                  </label>
                  <input
                    type="text"
                    value={p.dk_version}
                    onChange={e => update('dk_version', e.target.value)}
                    className="input-field"
                    placeholder="e.g. S00-V1.0.6.0"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-600 mb-1.5">
                  Run-Job Path <span className="text-red-400">*</span>
                </label>
                <input
                  type="text"
                  value={p.run_job_path}
                  onChange={e => update('run_job_path', e.target.value)}
                  className="input-field"
                  placeholder="Directory where setup.json will be written"
                />
                <p className="text-xs text-gray-400 mt-1.5">
                  Directory where{' '}
                  <code className="bg-gray-100 border border-gray-200 text-gray-600 px-1 py-0.5 rounded text-xs font-mono">
                    setup.json
                  </code>{' '}
                  will be written before the job is started.
                </p>
              </div>
            </div>
          </div>

          {/* ── Links & Config ────────────────────────────────────────── */}
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100">
              <p className="section-label">Links &amp; Config</p>
            </div>

            <div className="px-6 py-5 space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-gray-600 mb-1.5">
                    Jira # <span className="text-red-400">*</span>
                  </label>
                  <input
                    type="text"
                    value={p.jira_number}
                    onChange={e => update('jira_number', e.target.value)}
                    className="input-field"
                    placeholder="e.g. 12345"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-600 mb-1.5">Jira URL</label>
                  <input
                    type="text"
                    value={p.jira_url}
                    onChange={e => update('jira_url', e.target.value)}
                    className="input-field"
                    placeholder="https://jira.company.com/browse/PROJECT-0"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* ── Advanced (collapsible) ────────────────────────────────── */}
          <details className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden group">
            <summary className="flex items-center justify-between px-6 py-4 cursor-pointer select-none hover:bg-gray-50 transition-colors">
              <div className="flex items-center gap-2">
                <p className="section-label">Advanced</p>
                <span className="text-xs text-gray-400 font-normal normal-case tracking-normal">
                  Scope File, SC Common DK Path
                </span>
              </div>
              <svg
                className="w-4 h-4 text-gray-400 transition-transform group-open:rotate-180"
                fill="none" stroke="currentColor" viewBox="0 0 24 24"
              >
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            </summary>

            <div className="px-6 pb-5 pt-1 border-t border-gray-100">
              <div className="grid grid-cols-2 gap-4 mt-3">
                <div>
                  <label className="block text-xs font-semibold text-gray-600 mb-1.5">Scope File</label>
                  <input
                    type="text"
                    value={p.scope_file}
                    onChange={e => update('scope_file', e.target.value)}
                    className="input-field"
                    placeholder="Path to scope file"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-600 mb-1.5">SC Common DK Path</label>
                  <input
                    type="text"
                    value={p.sc_common_dk_path}
                    onChange={e => update('sc_common_dk_path', e.target.value)}
                    className="input-field"
                    placeholder="Path to SC common DK"
                  />
                </div>
              </div>
            </div>
          </details>

          {/* ── Error ─────────────────────────────────────────────────── */}
          {saveError && (
            <div className="flex items-start gap-3 bg-red-50 border border-red-200 text-red-700 rounded-xl px-4 py-3 text-sm">
              <svg className="w-4 h-4 mt-0.5 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
              </svg>
              <span>{saveError}</span>
            </div>
          )}

          {/* ── Action buttons ────────────────────────────────────────── */}
          <div className="flex gap-3 pt-1">
            <button
              type="submit"
              disabled={saving}
              className="btn-secondary flex-1 py-3"
            >
              {saved ? (
                <>
                  <svg className="w-4 h-4 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                  </svg>
                  <span className="text-green-600">Saved</span>
                </>
              ) : (
                'Save Project'
              )}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={handleSaveAndContinue}
              className="btn-primary flex-1 py-3"
            >
              {saving ? (
                <>
                  <span className="spinner" />
                  Saving&hellip;
                </>
              ) : (
                <>
                  Save and Continue
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7l5 5m0 0l-5 5m5-5H6" />
                  </svg>
                </>
              )}
            </button>
          </div>

        </div>
      </form>
    </div>
  )
}
