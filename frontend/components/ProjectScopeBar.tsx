'use client'

import { useState } from 'react'
import Link from 'next/link'
import type { ProjectStorage } from '@/lib/useProjectStorage'

// Tiny pill that shows the active project name (or "no project" link) in tool
// page headers.
export function ProjectScopeBadge({ ps }: { ps: ProjectStorage }) {
  if (ps.projectId === null) {
    return (
      <Link href="/explorer/projects"
        className="text-[11px] text-amber-600 hover:text-amber-700 italic transition-colors flex items-center gap-1">
        <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 3H5a2 2 0 00-2 2v4m6-6h10a2 2 0 012 2v4M9 3v18m0 0h10a2 2 0 002-2V9M9 21H5a2 2 0 01-2-2V9m0 0h18" />
        </svg>
        No project · select one
      </Link>
    )
  }
  return (
    <Link href="/explorer/projects"
      title="Switch project"
      className="text-[11px] text-slate-500 hover:text-blue-600 transition-colors flex items-center gap-1">
      <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
      </svg>
      <span>Project: <span className="font-semibold text-slate-700">{ps.projectName}</span></span>
    </Link>
  )
}

// Save/Reload-from-project button pair. No-op when there's no active project.
export function ProjectScopeActions({ ps }: { ps: ProjectStorage }) {
  const [confirmReload, setConfirmReload] = useState(false)

  if (ps.projectId === null) return null

  async function handleReload() {
    setConfirmReload(false)
    await ps.loadFromProject()
  }

  const lastSyncShort = ps.lastSyncedAt
    ? new Date(ps.lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : null

  return (
    <div className="flex items-center gap-1.5">
      {ps.error && (
        <span className="text-[10px] text-red-500 italic" title={ps.error}>save failed</span>
      )}
      {lastSyncShort && !ps.error && (
        <span className="text-[10px] text-slate-400 italic" title={`Last sync to project: ${ps.lastSyncedAt}`}>
          synced {lastSyncShort}
        </span>
      )}

      <button onClick={() => ps.saveToProject()}
        disabled={ps.saving || ps.loading}
        title="Save current state into this project on the server"
        className="flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:border-blue-300 hover:text-blue-700 transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
        {ps.saving ? (
          <span className="w-3 h-3 border-2 border-slate-200 border-t-blue-500 rounded-full animate-spin" />
        ) : (
          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
        )}
        Save to project
      </button>

      {confirmReload ? (
        <span className="flex items-center gap-1 text-[11px]">
          <span className="text-slate-500">Discard local?</span>
          <button onClick={handleReload}
            className="px-2 py-0.5 rounded font-semibold bg-red-500 text-white hover:bg-red-400">Yes</button>
          <button onClick={() => setConfirmReload(false)}
            className="px-2 py-0.5 rounded font-semibold bg-slate-200 text-slate-600 hover:bg-slate-300">No</button>
        </span>
      ) : (
        <button onClick={() => setConfirmReload(true)}
          disabled={ps.saving || ps.loading}
          title="Replace current state with the version saved in this project"
          className="flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:border-amber-300 hover:text-amber-700 transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
          {ps.loading ? (
            <span className="w-3 h-3 border-2 border-slate-200 border-t-amber-500 rounded-full animate-spin" />
          ) : (
            <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
          )}
          Reload from project
        </button>
      )}
    </div>
  )
}
