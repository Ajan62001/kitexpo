'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useApp } from '@/lib/store'
import { apiListProjects, apiDeleteProject, apiGetProject, apiCopyProject } from '@/lib/api'

interface ProjectSummary {
  id: number
  name: string
  created_at: string
  updated_at: string
  summary: {
    release_path: string
    kit_count: number
    view_count: number
    qa_flows: string[]
  }
}

export default function ProjectsPage() {
  const { dispatch } = useApp()
  const router = useRouter()

  const [projects, setProjects] = useState<ProjectSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [deletingId, setDeletingId] = useState<number | null>(null)
  const [loadingId, setLoadingId] = useState<number | null>(null)
  const [copyingId, setCopyingId] = useState<number | null>(null)

  useEffect(() => {
    fetchProjects()
  }, [])

  async function fetchProjects() {
    setLoading(true)
    setError('')
    try {
      const data = await apiListProjects()
      setProjects(data)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load projects')
    } finally {
      setLoading(false)
    }
  }

  function handleNewProject() {
    dispatch({ type: 'NEW_PROJECT' })
    router.push('/explorer/kit')
  }

  async function handleOpen(project: ProjectSummary) {
    setLoadingId(project.id)
    try {
      const full = await apiGetProject(project.id)
      const stored = localStorage.getItem('kit_explorer_state')
      const current = stored ? JSON.parse(stored) : {}
      dispatch({
        type: 'LOAD_STATE',
        payload: {
          ...full.data,
          user: current.user ?? null,
          token: current.token ?? null,
          projectId: full.id,
          projectName: full.name,
        },
      })
      router.push('/explorer/kit')
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to open project')
    } finally {
      setLoadingId(null)
    }
  }

  async function handleCopy(project: ProjectSummary) {
    setCopyingId(project.id)
    try {
      const created = await apiCopyProject(project.id)
      const full = await apiGetProject(created.id)
      setProjects(prev => [
        ...prev,
        {
          id: full.id,
          name: full.name,
          created_at: full.created_at,
          updated_at: full.updated_at,
          summary: project.summary,
        },
      ])
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to copy project')
    } finally {
      setCopyingId(null)
    }
  }

  async function handleDelete(id: number) {
    if (!confirm('Delete this project? This cannot be undone.')) return
    setDeletingId(id)
    try {
      await apiDeleteProject(id)
      setProjects(prev => prev.filter(p => p.id !== id))
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to delete project')
    } finally {
      setDeletingId(null)
    }
  }

  function fmt(iso: string) {
    try {
      return new Date(iso).toLocaleString()
    } catch {
      return iso
    }
  }

  return (
    <div className="p-8 max-w-5xl">
      {/* ── Page header ───────────────────────────────────────────────── */}
      <div className="flex items-center justify-between mb-8">
        <div className="flex items-center gap-3">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">My Projects</h1>
            <p className="text-sm text-gray-500 mt-0.5">Manage your saved kit configurations</p>
          </div>
          {!loading && (
            <span className="ml-1 inline-flex items-center justify-center min-w-[1.75rem] h-7 px-2 bg-blue-100 text-blue-700 text-sm font-semibold rounded-full">
              {projects.length}
            </span>
          )}
        </div>

        <button onClick={handleNewProject} className="btn-primary">
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
          </svg>
          New Project
        </button>
      </div>

      {/* ── Error ─────────────────────────────────────────────────────── */}
      {error && (
        <div className="mb-6 flex items-start gap-3 bg-red-50 border border-red-200 text-red-700 rounded-xl px-4 py-3 text-sm">
          <svg className="w-4 h-4 mt-0.5 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
            <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
          </svg>
          <span>{error}</span>
        </div>
      )}

      {/* ── Loading skeleton ──────────────────────────────────────────── */}
      {loading && (
        <div className="space-y-3">
          {[1, 2, 3].map(i => (
            <div key={i} className="bg-white rounded-xl border border-gray-200 p-5 animate-pulse">
              <div className="flex items-start justify-between gap-4">
                <div className="flex-1 space-y-2">
                  <div className="h-4 bg-gray-200 rounded w-48" />
                  <div className="h-3 bg-gray-100 rounded w-80" />
                  <div className="h-3 bg-gray-100 rounded w-64" />
                </div>
                <div className="flex gap-2">
                  <div className="h-9 w-20 bg-gray-200 rounded-lg" />
                  <div className="h-9 w-20 bg-gray-100 rounded-lg" />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* ── Empty state ───────────────────────────────────────────────── */}
      {!loading && projects.length === 0 && (
        <div className="flex flex-col items-center justify-center py-24 bg-white rounded-2xl border-2 border-dashed border-gray-200">
          <div className="w-16 h-16 rounded-2xl bg-blue-50 flex items-center justify-center mb-4">
            <svg className="w-8 h-8 text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5}
                d="M3 7a2 2 0 012-2h3.586a1 1 0 01.707.293L11 7h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" />
            </svg>
          </div>
          <h3 className="text-lg font-semibold text-gray-800 mb-1">No projects yet</h3>
          <p className="text-gray-400 text-sm mb-6">Get started by creating your first kit configuration project.</p>
          <button onClick={handleNewProject} className="btn-primary">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
            </svg>
            New Project
          </button>
        </div>
      )}

      {/* ── Project list ──────────────────────────────────────────────── */}
      {!loading && projects.length > 0 && (
        <div className="space-y-3">
          {projects.map(project => (
            <div
              key={project.id}
              className="group bg-white border border-gray-200 rounded-xl p-5 hover:shadow-md hover:-translate-y-px transition-all duration-150"
            >
              <div className="flex items-start justify-between gap-4">
                {/* Left accent */}
                <div className="w-1 self-stretch rounded-full bg-blue-500 flex-shrink-0 opacity-60 group-hover:opacity-100 transition-opacity" />

                {/* Content */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2.5 mb-1.5">
                    <h2 className="text-base font-semibold text-gray-900 truncate">{project.name}</h2>
                    <span className="text-xs bg-gray-100 text-gray-500 rounded-full px-2 py-0.5 font-mono flex-shrink-0">
                      #{project.id}
                    </span>
                  </div>

                  {project.summary.release_path && (
                    <p className="text-xs text-gray-400 font-mono truncate mb-2.5 bg-gray-50 rounded px-2 py-1 border border-gray-100 inline-block max-w-full">
                      {project.summary.release_path}
                    </p>
                  )}

                  {/* Chips row */}
                  <div className="flex flex-wrap items-center gap-2 mb-2.5">
                    <span className="inline-flex items-center gap-1.5 bg-blue-50 text-blue-700 border border-blue-100 text-xs font-medium px-2.5 py-1 rounded-full">
                      <span className="w-1.5 h-1.5 rounded-full bg-blue-500" />
                      {project.summary.kit_count} kit{project.summary.kit_count !== 1 ? 's' : ''}
                    </span>
                    <span className="inline-flex items-center gap-1.5 bg-emerald-50 text-emerald-700 border border-emerald-100 text-xs font-medium px-2.5 py-1 rounded-full">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                      {project.summary.view_count} view{project.summary.view_count !== 1 ? 's' : ''}
                    </span>
                    {project.summary.qa_flows.map(f => (
                      <span key={f} className="bg-slate-100 text-slate-600 text-xs font-medium px-2.5 py-1 rounded-full border border-slate-200">
                        {f}
                      </span>
                    ))}
                  </div>

                  {/* Timestamps */}
                  <div className="flex gap-4 text-xs text-gray-400">
                    <span>Created {fmt(project.created_at)}</span>
                    <span className="text-gray-300">&middot;</span>
                    <span>Updated {fmt(project.updated_at)}</span>
                  </div>
                </div>

                {/* Actions */}
                <div className="flex items-center gap-2 flex-shrink-0">
                  <button
                    onClick={() => handleOpen(project)}
                    disabled={loadingId === project.id}
                    className="btn-primary py-2 px-4"
                  >
                    {loadingId === project.id ? (
                      <>
                        <span className="spinner" />
                        Opening&hellip;
                      </>
                    ) : (
                      'Open'
                    )}
                  </button>
                  <button
                    onClick={() => handleCopy(project)}
                    disabled={copyingId === project.id}
                    className="inline-flex items-center justify-center gap-2 bg-white border border-gray-200 text-gray-600 hover:bg-gray-50 hover:border-gray-300 text-sm font-medium px-4 py-2 rounded-lg transition-all duration-150 disabled:opacity-50 disabled:cursor-not-allowed"
                    title="Duplicate project"
                  >
                    {copyingId === project.id ? (
                      <span className="spinner" />
                    ) : (
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                          d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                      </svg>
                    )}
                    Copy
                  </button>
                  <button
                    onClick={() => handleDelete(project.id)}
                    disabled={deletingId === project.id}
                    className="inline-flex items-center justify-center gap-2 bg-white border border-red-200 text-red-500 hover:bg-red-50 hover:border-red-300 text-sm font-medium px-4 py-2 rounded-lg transition-all duration-150 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {deletingId === project.id ? (
                      <span className="spinner" />
                    ) : (
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                          d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                      </svg>
                    )}
                    Delete
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
