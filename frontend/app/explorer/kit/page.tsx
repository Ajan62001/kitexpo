'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { useApp, KitGroup, KitInfo, SelectedKit, PATH_FLOWS, DUAL_PATH_FLOWS } from '@/lib/store'
import { apiSearchKits } from '@/lib/api'
import { useSaveProject } from '@/lib/useSaveProject'

export default function KitPage() {
  const { state, dispatch } = useApp()
  const router = useRouter()

  const [searchPath, setSearchPath]     = useState(state.releasePath)
  const [continueError, setContinueError] = useState('')
  const [searching, setSearching]       = useState(false)
  const [searchError, setSearchError]   = useState('')
  const [expandedGroup, setExpandedGroup] = useState<string | null>(null)
  const { save, saving, saveError }     = useSaveProject()

  const hasData = Object.keys(state.kitGroups).length > 0

  // ---------- Search ----------
  async function handleSearch() {
    if (!searchPath.trim()) return
    setSearching(true)
    setSearchError('')
    try {
      const data = await apiSearchKits(searchPath.trim())
      dispatch({
        type: 'SET_RELEASE_DATA',
        payload: {
          path: searchPath.trim(),
          views: data.views,
          qaFlows: data.qa_flows,
          kitGroups: data.kit_groups,
        },
      })
      setExpandedGroup(null)
    } catch (err: unknown) {
      setSearchError(err instanceof Error ? err.message : 'Search failed')
    } finally {
      setSearching(false)
    }
  }

  // ---------- Global QA flow selection ----------
  const selectedQa = state.selectedQaFlows
  const availableQa = state.availableQaFlows
  const allQaSelected = availableQa.length > 0 && availableQa.every(f => selectedQa.includes(f))

  function toggleAllQa() {
    dispatch({ type: 'SET_ALL_QA_FLOWS', payload: allQaSelected ? [] : [...availableQa] })
  }

  // ---------- Global view selection ----------
  const selectedViews = state.selectedViews
  const allViewsSelected =
    state.availableViews.length > 0 && state.availableViews.every(v => selectedViews.includes(v))

  function toggleAllViews() {
    dispatch({ type: 'SET_ALL_VIEWS', payload: allViewsSelected ? [] : [...state.availableViews] })
  }

  // ---------- Flow path helpers ----------
  function getFlowPath(flow: string) { return state.flowPaths[flow]?.path ?? '' }
  function getCellList(flow: string) { return state.flowPaths[flow]?.cell_list_path ?? '' }
  function getPvtList(flow: string) { return state.flowPaths[flow]?.pvt_list_path ?? '' }
  function setFlowPath(flow: string, val: string) {
    dispatch({ type: 'SET_FLOW_PATH', payload: { flow, config: { ...state.flowPaths[flow], path: val } } })
  }
  function setCellList(flow: string, val: string) {
    dispatch({ type: 'SET_FLOW_PATH', payload: { flow, config: { ...state.flowPaths[flow], cell_list_path: val } } })
  }
  function setPvtList(flow: string, val: string) {
    dispatch({ type: 'SET_FLOW_PATH', payload: { flow, config: { ...state.flowPaths[flow], pvt_list_path: val } } })
  }

  const selectedPathFlows = selectedQa.filter(f => PATH_FLOWS.has(f))
  const selectedDualFlows = selectedQa.filter(f => DUAL_PATH_FLOWS.has(f))

  // ---------- Kit helpers ----------
  function isGroupFullySelected(type: string): boolean {
    const group = state.kitGroups[type]
    if (!group) return false
    return group.kits.every(k => state.selectedKits.find(s => s.name === k.name))
  }

  function isKitSelected(name: string) {
    return !!state.selectedKits.find(k => k.name === name)
  }

  function getKitSelectedFlows(name: string): string[] {
    return state.selectedKits.find(k => k.name === name)?.selected_flows ?? []
  }

  function kitSupportedFlows(kit: KitInfo): string[] {
    return kit.flows
      .map(f => f.name)
      .filter(n => availableQa.includes(n))
  }

  function makeKit(kit: KitInfo, type: string): SelectedKit {
    return { name: kit.name, type, raw_flows: kit.raw_flows, selected_flows: [] }
  }

  function toggleGroup(type: string) {
    const group = state.kitGroups[type]
    if (!group) return
    dispatch({
      type: 'SET_KITS_FOR_GROUP',
      payload: { type, kits: group.kits.map(k => makeKit(k, type)), select: !isGroupFullySelected(type) },
    })
  }

  function toggleKit(kit: KitInfo, type: string) {
    dispatch({ type: 'TOGGLE_KIT', payload: makeKit(kit, type) })
  }

  function toggleKitFlow(kitName: string, flowName: string) {
    const current = getKitSelectedFlows(kitName)
    const updated = current.includes(flowName)
      ? current.filter(f => f !== flowName)
      : [...current, flowName]
    dispatch({ type: 'SET_KIT_FLOWS', payload: { kitName, flows: updated } })
  }

  function toggleAllKitFlows(kit: KitInfo) {
    const supported = kitSupportedFlows(kit)
    const current = getKitSelectedFlows(kit.name)
    const allOn = supported.length > 0 && supported.every(f => current.includes(f))
    dispatch({ type: 'SET_KIT_FLOWS', payload: { kitName: kit.name, flows: allOn ? [] : supported } })
  }

  // ---------- Expanded kit group view ----------
  function renderExpandedGroup(type: string, group: KitGroup) {
    const allGroupSel = group.kits.every(k => isKitSelected(k.name))

    return (
      <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
        {/* Expanded header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100 bg-gray-50">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setExpandedGroup(null)}
              className="inline-flex items-center gap-1.5 text-sm text-blue-600 hover:text-blue-700 font-medium transition-colors"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
              </svg>
              Back
            </button>
            <span className="text-gray-300">/</span>
            <h3 className="font-semibold text-gray-800">{type} Kits</h3>
            <span className="bg-gray-200 text-gray-600 text-xs font-medium px-2 py-0.5 rounded-full">
              {group.kit_count}
            </span>
          </div>

          <button
            onClick={() =>
              dispatch({
                type: 'SET_KITS_FOR_GROUP',
                payload: { type, kits: group.kits.map(k => makeKit(k, type)), select: !allGroupSel },
              })
            }
            className="text-xs text-blue-600 hover:text-blue-700 font-medium transition-colors"
          >
            {allGroupSel ? 'Deselect all' : 'Select all'}
          </button>
        </div>

        {/* Kit rows */}
        <div className="divide-y divide-gray-50">
          {group.kits.map(kit => {
            const selected = isKitSelected(kit.name)
            const supported = kitSupportedFlows(kit)
            const kitFlows = getKitSelectedFlows(kit.name)
            const allFlowsOn = supported.length > 0 && supported.every(f => kitFlows.includes(f))

            return (
              <div
                key={kit.name}
                className={`px-5 py-4 transition-colors ${
                  selected ? 'bg-blue-50/60' : 'bg-white hover:bg-gray-50/50'
                }`}
              >
                <label className="flex items-center gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={selected}
                    onChange={() => toggleKit(kit, type)}
                    className="w-4 h-4 accent-blue-600 flex-shrink-0 rounded"
                  />
                  <span className={`text-sm font-mono font-medium break-all ${selected ? 'text-blue-800' : 'text-gray-800'}`}>
                    {kit.name}
                  </span>
                </label>

                {selected && (
                  <div className="mt-3 ml-7">
                    {supported.length === 0 ? (
                      <p className="text-xs text-gray-400 italic">No QA flows available for this kit.</p>
                    ) : (
                      <>
                        <div className="flex items-center gap-2 mb-2">
                          <span className="section-label">Flows to run</span>
                          <button
                            onClick={() => toggleAllKitFlows(kit)}
                            className="text-xs text-blue-600 hover:text-blue-700 font-medium transition-colors"
                          >
                            {allFlowsOn ? 'Deselect all' : 'Select all'}
                          </button>
                        </div>

                        <div className="flex flex-wrap gap-1.5">
                          {supported.map(flowName => {
                            const active = kitFlows.includes(flowName)
                            const needsPath = PATH_FLOWS.has(flowName) || DUAL_PATH_FLOWS.has(flowName)
                            return (
                              <button
                                key={flowName}
                                onClick={() => toggleKitFlow(kit.name, flowName)}
                                className={`flow-badge text-xs ${active ? 'flow-badge-selected' : 'flow-badge-unselected'}`}
                              >
                                {flowName}
                                {needsPath && (
                                  <span className={`ml-1 ${active ? 'text-blue-200' : 'text-gray-400'}`}>*</span>
                                )}
                              </button>
                            )
                          })}
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>

        {/* Footer */}
        <div className="px-5 py-4 border-t border-gray-100 bg-gray-50 flex items-center justify-between">
          <p className="text-xs text-gray-500">
            {group.kits.filter(k => isKitSelected(k.name)).length} of {group.kit_count} selected
          </p>
          <button
            onClick={() => setExpandedGroup(null)}
            className="btn-primary py-2 px-4"
          >
            Apply Selection
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="p-8">
      {/* ── Page header ───────────────────────────────────────────────── */}
      <div className="flex items-start justify-between mb-7">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Quest</h1>
          <p className="text-sm text-gray-500 mt-0.5">Enter the path containing your kit folders — each subfolder is a kit, and its subdirectories are the views</p>
        </div>
        <div className="flex items-center gap-2">
          {state.releasePath && (
            <div className="flex items-center gap-2 bg-white border border-gray-200 rounded-lg px-3 py-1.5 shadow-sm max-w-xs">
              <svg className="w-3.5 h-3.5 text-gray-400 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 7a2 2 0 012-2h3.586a1 1 0 01.707.293L11 7h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" />
              </svg>
              <span className="text-xs text-gray-500 font-mono truncate">{state.releasePath}</span>
            </div>
          )}
        </div>
      </div>


      {/* ── Search bar ────────────────────────────────────────────────── */}
      <div className="flex gap-2.5 mb-7">
        <div className="flex items-center bg-white border border-gray-300 rounded-xl flex-1 px-4 gap-3 shadow-sm focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-500/20 transition-all">
          <svg className="w-4 h-4 text-gray-400 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
          </svg>
          <input
            type="text"
            placeholder="Path to release directory containing kit folders…"
            value={searchPath}
            onChange={e => setSearchPath(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && handleSearch()}
            className="flex-1 py-3 text-sm outline-none text-gray-800 placeholder-gray-400 bg-transparent"
          />
          {searchPath && (
            <button
              onClick={() => setSearchPath('')}
              className="text-gray-300 hover:text-gray-500 transition-colors"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          )}
        </div>
        <button
          onClick={handleSearch}
          disabled={searching}
          className="btn-primary px-6"
        >
          {searching ? (
            <>
              <span className="spinner" />
              Searching&hellip;
            </>
          ) : (
            'Search'
          )}
        </button>
      </div>

      {/* ── Search error ──────────────────────────────────────────────── */}
      {searchError && (
        <div className="mb-6 flex items-start gap-3 bg-red-50 border border-red-200 text-red-700 rounded-xl px-4 py-3 text-sm">
          <svg className="w-4 h-4 mt-0.5 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
            <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
          </svg>
          <span>{searchError}</span>
        </div>
      )}

      {/* ── Empty prompt ──────────────────────────────────────────────── */}
      {!hasData && !searchError && (
        <div className="flex flex-col items-center justify-center py-20 text-center">
          <div className="w-14 h-14 rounded-2xl bg-blue-50 flex items-center justify-center mb-4">
            <svg className="w-7 h-7 text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
          </div>
          <p className="text-gray-600 font-medium mb-1">Enter your kits directory</p>
          <p className="text-gray-400 text-sm">Each subfolder is a kit. Subdirectories inside each kit folder are its views.</p>
        </div>
      )}

      {/* ── Main content ──────────────────────────────────────────────── */}
      {hasData && (
        <div className="space-y-5">

          {/* ── QA Flows card ─────────────────────────────────────────── */}
          <section className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
            <div className="px-5 py-4 border-b border-gray-100 flex items-center gap-3">
              <div>
                <p className="section-label">QA Flows</p>
                <p className="text-xs text-gray-400 mt-0.5">Global defaults applied to all kits &mdash; override per kit via the detail view</p>
              </div>
              <label className="ml-auto flex items-center gap-2 cursor-pointer text-sm text-gray-500 hover:text-gray-700 transition-colors">
                <input
                  type="checkbox"
                  checked={allQaSelected}
                  onChange={toggleAllQa}
                  className="w-3.5 h-3.5 accent-blue-600"
                />
                <span className="text-xs font-medium">Select all</span>
              </label>
            </div>

            <div className="px-5 py-4">
              <div className="flex flex-wrap gap-2">
                {availableQa.map(flow => {
                  const sel = selectedQa.includes(flow)
                  const needsPath = PATH_FLOWS.has(flow) || DUAL_PATH_FLOWS.has(flow)
                  return (
                    <button
                      key={flow}
                      onClick={() => dispatch({ type: 'TOGGLE_QA_FLOW', payload: flow })}
                      className={`flow-badge ${sel ? 'flow-badge-selected' : 'flow-badge-unselected'}`}
                    >
                      {flow}{needsPath && sel ? ' *' : ''}
                    </button>
                  )
                })}
              </div>

              {/* Path inputs */}
              {(selectedPathFlows.length > 0 || selectedDualFlows.length > 0) && (
                <div className="mt-5 pt-4 border-t border-gray-100 space-y-4">
                  <div className="flex items-center gap-2">
                    <p className="section-label">Paths for selected flows</p>
                    <span className="text-xs text-gray-400 font-normal normal-case tracking-normal">
                      (leave blank to use per-kit default)
                    </span>
                  </div>

                  {selectedPathFlows.map(flow => (
                    <div
                      key={flow}
                      className="flex items-center gap-3 bg-amber-50 border border-amber-100 rounded-lg px-4 py-3"
                    >
                      <label className="text-sm font-semibold text-amber-700 w-32 flex-shrink-0">{flow}</label>
                      <input
                        type="text"
                        placeholder={`Global path override for ${flow}…`}
                        value={getFlowPath(flow)}
                        onChange={e => setFlowPath(flow, e.target.value)}
                        className="flex-1 bg-white border border-amber-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 transition-all"
                      />
                    </div>
                  ))}

                  {selectedDualFlows.map(flow => (
                    <div
                      key={flow}
                      className="bg-amber-50 border border-amber-100 rounded-lg px-4 py-3 space-y-2"
                    >
                      <p className="text-sm font-semibold text-amber-700">{flow}</p>
                      <div className="flex items-center gap-3 pl-3">
                        <label className="text-xs text-amber-600 w-24 flex-shrink-0">CELL_LIST</label>
                        <input
                          type="text"
                          placeholder="Path to cell list…"
                          value={getCellList(flow)}
                          onChange={e => setCellList(flow, e.target.value)}
                          className="flex-1 bg-white border border-amber-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 transition-all"
                        />
                      </div>
                      <div className="flex items-center gap-3 pl-3">
                        <label className="text-xs text-amber-600 w-24 flex-shrink-0">PVT_LIST</label>
                        <input
                          type="text"
                          placeholder="Path to PVT list…"
                          value={getPvtList(flow)}
                          onChange={e => setPvtList(flow, e.target.value)}
                          className="flex-1 bg-white border border-amber-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 transition-all"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* ── Views card ────────────────────────────────────────────── */}
          <section className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
            <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
              <p className="section-label">Views</p>
              <button
                onClick={toggleAllViews}
                className="text-xs text-blue-600 hover:text-blue-700 font-medium transition-colors"
              >
                {allViewsSelected ? 'Deselect All' : 'Select All'}
              </button>
            </div>
            <div className="px-5 py-4 flex flex-wrap gap-2">
              {state.availableViews.map(view => {
                const sel = selectedViews.includes(view)
                return (
                  <button
                    key={view}
                    onClick={() => dispatch({ type: 'TOGGLE_VIEW', payload: view })}
                    className={`flow-badge ${sel ? 'flow-badge-selected' : 'flow-badge-unselected'}`}
                  >
                    {view}
                  </button>
                )
              })}
            </div>
          </section>

          {/* ── Kit selection ─────────────────────────────────────────── */}
          {expandedGroup ? (
            renderExpandedGroup(expandedGroup, state.kitGroups[expandedGroup])
          ) : (
            <section className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
              <div className="px-5 py-4 border-b border-gray-100 flex items-center gap-3">
                <div>
                  <p className="section-label">Select Kits</p>
                  <p className="text-xs text-gray-400 mt-0.5">
                    Click a card to toggle the whole group &middot; click the arrow to pick individual kits and configure flows
                  </p>
                </div>
                {state.selectedKits.length > 0 && (
                  <span className="ml-auto bg-blue-100 text-blue-700 text-xs font-semibold px-2.5 py-1 rounded-full">
                    {state.selectedKits.length} selected
                  </span>
                )}
              </div>

              <div className="px-5 py-5">
                <div className="flex flex-wrap gap-4">
                  {Object.entries(state.kitGroups).map(([type, group]) => {
                    const allSel = isGroupFullySelected(type)
                    const someSel = group.kits.some(k => isKitSelected(k.name))
                    return (
                      <div key={type} className={`kit-card ${allSel ? 'kit-card-selected' : ''}`}>
                        {/* Selection indicator */}
                        {allSel && (
                          <div className="absolute top-3 right-10 w-5 h-5 rounded-full bg-blue-600 flex items-center justify-center">
                            <svg className="w-3 h-3 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                            </svg>
                          </div>
                        )}
                        {someSel && !allSel && (
                          <div className="absolute top-3.5 right-10 w-3.5 h-3.5 rounded bg-blue-400" />
                        )}

                        <div onClick={() => toggleGroup(type)} className="mb-3 pr-8 cursor-pointer">
                          <p className={`font-bold text-base ${allSel ? 'text-blue-800' : 'text-gray-900'}`}>{type}</p>
                          <p className={`text-xs mt-0.5 ${allSel ? 'text-blue-600' : 'text-gray-400'}`}>Technology {type}</p>
                          <div className="flex gap-1.5 mt-2.5">
                            <span className="bg-gray-800 text-gray-200 text-xs px-2 py-0.5 rounded font-medium">
                              {group.kit_count} kits
                            </span>
                            <span className="bg-gray-800 text-gray-200 text-xs px-2 py-0.5 rounded font-medium">
                              {group.view_count} views
                            </span>
                          </div>
                        </div>

                        <button
                          onClick={e => { e.stopPropagation(); setExpandedGroup(type) }}
                          className={`absolute bottom-3 right-3 w-6 h-6 rounded-full flex items-center justify-center transition-all ${
                            allSel
                              ? 'text-blue-500 hover:bg-blue-100'
                              : 'text-gray-400 hover:text-blue-600 hover:bg-blue-50'
                          }`}
                          title="Pick individual kits & set flows"
                        >
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                          </svg>
                        </button>
                      </div>
                    )
                  })}
                </div>
              </div>
            </section>
          )}

          {/* ── Save and Continue bar ─────────────────────────────────── */}
          {!expandedGroup && (
            <div className="sticky bottom-0 bg-white/90 backdrop-blur-sm border border-gray-200 rounded-xl shadow-lg px-5 py-4 flex items-center gap-4">
              <div className="flex-1">
                <label className="block text-xs font-semibold text-gray-500 mb-1.5 uppercase tracking-wide">
                  Project name
                </label>
                <input
                  type="text"
                  placeholder="Enter a name for this project…"
                  value={state.projectName}
                  onChange={e => dispatch({ type: 'SET_PROJECT_META', payload: { projectId: state.projectId, projectName: e.target.value } })}
                  className="input-field py-2"
                />
              </div>

              <div className="flex flex-col items-end gap-1.5 flex-shrink-0">
                {(continueError || saveError) && (
                  <p className="text-xs text-red-600 text-right">{continueError || saveError}</p>
                )}
                <button
                  disabled={saving}
                  onClick={async () => {
                    if (state.selectedKits.length === 0) {
                      setContinueError('Please select at least one kit before continuing.')
                      return
                    }
                    setContinueError('')
                    const ok = await save()
                    if (ok) router.push('/explorer/project')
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
                      Save and Continue
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7l5 5m0 0l-5 5m5-5H6" />
                      </svg>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
