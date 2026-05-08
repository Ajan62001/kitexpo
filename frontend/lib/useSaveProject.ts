import { useCallback, useState } from 'react'
import { useApp } from './store'
import { apiCreateProject, apiUpdateProject } from './api'

export function useSaveProject() {
  const { state, dispatch } = useApp()
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  const save = useCallback(async (): Promise<boolean> => {
    if (!state.projectName.trim()) {
      setSaveError('Please enter a project name before saving.')
      return false
    }
    setSaving(true)
    setSaveError('')
    try {
      // Strip non-serialisable items (functions etc.) — state is plain data
      const data = JSON.parse(JSON.stringify(state))
      if (state.projectId) {
        await apiUpdateProject(state.projectId, state.projectName, data)
      } else {
        const res = await apiCreateProject(state.projectName, data)
        dispatch({ type: 'SET_PROJECT_META', payload: { projectId: res.id, projectName: state.projectName } })
      }
      return true
    } catch (err: unknown) {
      setSaveError(err instanceof Error ? err.message : 'Save failed')
      return false
    } finally {
      setSaving(false)
    }
  }, [state, dispatch])

  return { save, saving, saveError, setSaveError }
}
