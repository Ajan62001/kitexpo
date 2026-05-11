'use client'

import { useEffect } from 'react'

/**
 * Listens for Cmd+K / Ctrl+K and calls the handler.
 * Ignored when the focused element is an input/textarea AND the user is typing
 * something other than the shortcut chord — we still trigger on the chord
 * regardless, so palette-from-input works.
 */
export function useGlobalShortcut(onTrigger: () => void) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const cmdOrCtrl = e.metaKey || e.ctrlKey
      if (cmdOrCtrl && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault()
        onTrigger()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onTrigger])
}
