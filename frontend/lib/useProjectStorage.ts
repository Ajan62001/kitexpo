'use client'

import { useState } from 'react'
import { useApp } from '@/lib/store'
import { apiGetProject, apiUpdateProject } from '@/lib/api'

// Project-scoped persistence helper for explorer tools.
//
// Each tool autosaves into localStorage under `${toolKey}:${projectId ?? 'global'}`.
// `componentKey` should be passed as `key` on the inner component so React fully
// remounts whenever the active project changes — the inner component then picks
// up the new project's saved state via lazy useState init.
//
// Two manual operations on top of the autosave layer:
//   - saveToProject:   pushes the current local state into project.data on the
//                      backend (under the same toolKey field).
//   - loadFromProject: replaces local state with project.data[toolKey] from the
//                      backend and forces the component to remount.

export type ProjectStorage = {
  projectId: number | null
  projectName: string
  storageKey: string
  componentKey: string
  saving: boolean
  loading: boolean
  lastSyncedAt: string | null
  error: string | null
  saveToProject: () => Promise<void>
  loadFromProject: () => Promise<void>
}

interface ProjectShape {
  id: number
  name: string
  data?: Record<string, unknown>
}

export function useProjectStorage(toolKey: string): ProjectStorage {
  const { state } = useApp()
  const projectId = state.projectId
  const projectName = state.projectName

  const [reload, setReload] = useState(0)
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(false)
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const storageKey = `${toolKey}:${projectId ?? 'global'}`
  const componentKey = `${storageKey}::${reload}`

  async function saveToProject() {
    if (projectId === null || saving) return
    setError(null)
    setSaving(true)
    try {
      const local = typeof window !== 'undefined' ? localStorage.getItem(storageKey) : null
      const localObj = local ? JSON.parse(local) : null
      const project = (await apiGetProject(projectId)) as ProjectShape
      const newData = { ...(project.data ?? {}), [toolKey]: localObj }
      await apiUpdateProject(projectId, project.name, newData)
      setLastSyncedAt(new Date().toISOString())
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  async function loadFromProject() {
    if (projectId === null || loading) return
    setError(null)
    setLoading(true)
    try {
      const project = (await apiGetProject(projectId)) as ProjectShape
      const saved = (project.data ?? {})[toolKey]
      if (typeof window !== 'undefined') {
        if (saved == null) {
          localStorage.removeItem(storageKey)
        } else {
          localStorage.setItem(storageKey, JSON.stringify(saved))
        }
      }
      setReload(c => c + 1)
      setLastSyncedAt(new Date().toISOString())
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Load failed')
    } finally {
      setLoading(false)
    }
  }

  return {
    projectId, projectName,
    storageKey, componentKey,
    saving, loading, lastSyncedAt, error,
    saveToProject, loadFromProject,
  }
}
