'use client'

import React, { createContext, useContext, useEffect, useReducer } from 'react'

// ---------- Types ----------

export interface User {
  first_name: string
  last_name: string
  knox_id: string
}

export interface ParsedFlow {
  name: string
  params: string | null
  raw: string
}

export interface KitInfo {
  name: string
  flows: ParsedFlow[]
  raw_flows: string[]
}

export interface KitGroup {
  kits: KitInfo[]
  kit_count: number
  view_count: number
}

export interface FlowPathConfig {
  path?: string
  cell_list_path?: string
  pvt_list_path?: string
}

export interface SelectedKit {
  name: string
  type: string
  raw_flows: string[]
  selected_flows: string[]  // explicit per-kit flow selection
}

export interface ProjectDetails {
  tech: string
  tech_type: string
  customer: string
  targeted_customer: string
  release_date: string
  dk_version: string
  delete_data: string
  jira_number: string
  jira_url: string
  run_job_path: string
  scope_file: string
  sc_common_dk_path: string
}

export interface PvtListChecker {
  excel: string
  exclude: string
  lib_list: string
  target: string
  model_path: string
}

export interface LsfConfig {
  queues: string[]
  parallel_job_limits: Record<string, number>
}

export interface FileContext {
  filePath: string
  fileName: string
  content: string | null   // null for binary / HTML
  isPartial: boolean       // true when only a tail/chunk is loaded
}

// Per-page view state. Populated by the active page on mount, cleared on
// unmount. Structure-only (what's selected, not the data underneath) — the
// agent uses it to ground its replies in the user's current view. Ephemeral;
// excluded from localStorage persistence.
export interface ComparePageContext {
  selectedCell: string | null
  tab: 'attrs' | 'timing' | 'power' | 'family'
  timing: { arcKey: string | null; arcLabel: string | null; metric: string }
  power: {
    arcKey: string | null
    arcLabel: string | null
    metric: string
    whens: string[] | null
    combineMode: string
  }
  corners: { id: string; label: string; filePath: string }[]
  viewMode: 'sidebyside' | 'interleaved' | 'heatmap' | 'interpolate'
  numNotes: number
}

export interface PageContext {
  compare?: ComparePageContext
}

export interface AppState {
  user: User | null
  token: string | null
  // Active project metadata
  projectId: number | null
  projectName: string
  // Kit explorer state
  releasePath: string
  availableViews: string[]
  availableQaFlows: string[]
  kitGroups: Record<string, KitGroup>
  selectedViews: string[]
  selectedQaFlows: string[]
  flowPaths: Record<string, FlowPathConfig>
  selectedKits: SelectedKit[]
  projectDetails: ProjectDetails
  pvtListChecker: PvtListChecker
  lsfConfig: LsfConfig
  // Reports file context — not persisted, set by the Reports page
  fileContext: FileContext | null
  // Per-page view state for the agent's grounding. Excluded from persistence.
  pageContext: PageContext
}

// ---------- Initial state ----------

const defaultProject: ProjectDetails = {
  tech: '',
  tech_type: 'YES',
  customer: '',
  targeted_customer: '',
  release_date: '',
  dk_version: '',
  delete_data: 'NO',
  jira_number: '',
  jira_url: '',
  run_job_path: '',
  scope_file: '',
  sc_common_dk_path: '',
}

const defaultPvt: PvtListChecker = {
  excel: '',
  exclude: '',
  lib_list: '',
  target: '',
  model_path: '',
}

const defaultLsf: LsfConfig = {
  queues: ['normal'],
  parallel_job_limits: { DATASHEETCHECKER: 1, NDM_GENERATION: 1 },
}

const initialState: AppState = {
  user: null,
  projectId: null,
  projectName: '',
  token: null,
  releasePath: '',
  availableViews: [],
  availableQaFlows: [],
  kitGroups: {},
  selectedViews: [],
  selectedQaFlows: [],
  flowPaths: {},
  selectedKits: [],
  projectDetails: defaultProject,
  pvtListChecker: defaultPvt,
  lsfConfig: defaultLsf,
  fileContext: null,
  pageContext: {},
}

// ---------- Actions ----------

type Action =
  | { type: 'SET_USER'; payload: { user: User; token: string } }
  | { type: 'LOGOUT' }
  | { type: 'SET_PROJECT_META'; payload: { projectId: number | null; projectName: string } }
  | { type: 'NEW_PROJECT' }
  | { type: 'SET_RELEASE_DATA'; payload: { path: string; views: string[]; qaFlows: string[]; kitGroups: Record<string, KitGroup> } }
  | { type: 'TOGGLE_VIEW'; payload: string }
  | { type: 'SET_ALL_VIEWS'; payload: string[] }
  | { type: 'TOGGLE_QA_FLOW'; payload: string }
  | { type: 'SET_ALL_QA_FLOWS'; payload: string[] }
  | { type: 'SET_FLOW_PATH'; payload: { flow: string; config: FlowPathConfig } }
  | { type: 'TOGGLE_KIT'; payload: SelectedKit }
  | { type: 'SET_KITS_FOR_GROUP'; payload: { type: string; kits: SelectedKit[]; select: boolean } }
  | { type: 'SET_KIT_FLOWS'; payload: { kitName: string; flows: string[] } }
  | { type: 'CLEAR_KITS' }
  | { type: 'SET_PROJECT'; payload: Partial<ProjectDetails> }
  | { type: 'SET_PVT'; payload: Partial<PvtListChecker> }
  | { type: 'SET_LSF'; payload: Partial<LsfConfig> }
  | { type: 'SET_LSF_LIMIT'; payload: { flow: string; limit: number } }
  | { type: 'LOAD_STATE'; payload: AppState }
  | { type: 'SET_FILE_CONTEXT'; payload: FileContext }
  | { type: 'CLEAR_FILE_CONTEXT' }
  | { type: 'SET_PAGE_CONTEXT_COMPARE'; payload: ComparePageContext }
  | { type: 'CLEAR_PAGE_CONTEXT_COMPARE' }

// ---------- Reducer ----------

function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'SET_USER':
      return { ...state, user: action.payload.user, token: action.payload.token }

    case 'LOGOUT':
      return { ...initialState }

    case 'SET_PROJECT_META':
      return { ...state, projectId: action.payload.projectId, projectName: action.payload.projectName }

    case 'NEW_PROJECT':
      // Keep user/token, reset everything else
      return { ...initialState, user: state.user, token: state.token }

    case 'SET_RELEASE_DATA':
      return {
        ...state,
        releasePath: action.payload.path,
        availableViews: action.payload.views,
        availableQaFlows: action.payload.qaFlows,
        kitGroups: action.payload.kitGroups,
        selectedViews: action.payload.views,
        selectedQaFlows: [],
        selectedKits: [],
        flowPaths: {},
      }

    case 'TOGGLE_VIEW': {
      const v = action.payload
      const has = state.selectedViews.includes(v)
      return { ...state, selectedViews: has ? state.selectedViews.filter(x => x !== v) : [...state.selectedViews, v] }
    }

    case 'SET_ALL_VIEWS':
      return { ...state, selectedViews: action.payload }

    case 'TOGGLE_QA_FLOW': {
      const f = action.payload
      const has = state.selectedQaFlows.includes(f)
      const newGlobal = has ? state.selectedQaFlows.filter(x => x !== f) : [...state.selectedQaFlows, f]
      // Propagate to all selected kits: add or remove this flow where the kit supports it
      const updatedKits = state.selectedKits.map(kit => {
        const kitSupports = kit.raw_flows.some(raw => {
          const stripped = raw.replace(/^-/, '').trim()
          const name = stripped.split(':')[0]
          return name === f
        })
        if (!kitSupports) return kit
        const newFlows = has
          ? kit.selected_flows.filter(x => x !== f)
          : [...kit.selected_flows, f]
        return { ...kit, selected_flows: newFlows }
      })
      return { ...state, selectedQaFlows: newGlobal, selectedKits: updatedKits }
    }

    case 'SET_ALL_QA_FLOWS': {
      const newGlobal = action.payload
      // Propagate to all selected kits: set to intersection of newGlobal and kit supported flows
      const updatedKits = state.selectedKits.map(kit => {
        const supported = kit.raw_flows
          .map(raw => raw.replace(/^-/, '').trim().split(':')[0])
        const newFlows = newGlobal.filter(f => supported.includes(f))
        return { ...kit, selected_flows: newFlows }
      })
      return { ...state, selectedQaFlows: newGlobal, selectedKits: updatedKits }
    }

    case 'SET_FLOW_PATH':
      return {
        ...state,
        flowPaths: { ...state.flowPaths, [action.payload.flow]: action.payload.config },
      }

    case 'TOGGLE_KIT': {
      const kit = action.payload
      const exists = state.selectedKits.find(k => k.name === kit.name)
      if (exists) {
        return { ...state, selectedKits: state.selectedKits.filter(k => k.name !== kit.name) }
      }
      // New kit: initialise selected_flows from current global selection ∩ kit supported flows
      const supported = kit.raw_flows.map(raw => raw.replace(/^-/, '').trim().split(':')[0])
      const initialFlows = state.selectedQaFlows.filter(f => supported.includes(f))
      return { ...state, selectedKits: [...state.selectedKits, { ...kit, selected_flows: initialFlows }] }
    }

    case 'SET_KITS_FOR_GROUP': {
      const { type, kits, select } = action.payload
      const others = state.selectedKits.filter(k => k.type !== type)
      if (!select) return { ...state, selectedKits: others }
      // Initialise each kit's flows from global selection ∩ supported
      const initialised = kits.map(kit => {
        const supported = kit.raw_flows.map(raw => raw.replace(/^-/, '').trim().split(':')[0])
        return { ...kit, selected_flows: state.selectedQaFlows.filter(f => supported.includes(f)) }
      })
      return { ...state, selectedKits: [...others, ...initialised] }
    }

    case 'SET_KIT_FLOWS': {
      const { kitName, flows } = action.payload
      return {
        ...state,
        selectedKits: state.selectedKits.map(k =>
          k.name === kitName ? { ...k, selected_flows: flows } : k
        ),
      }
    }

    case 'CLEAR_KITS':
      return { ...state, selectedKits: [] }

    case 'SET_PROJECT':
      return { ...state, projectDetails: { ...state.projectDetails, ...action.payload } }

    case 'SET_PVT':
      return { ...state, pvtListChecker: { ...state.pvtListChecker, ...action.payload } }

    case 'SET_LSF':
      return { ...state, lsfConfig: { ...state.lsfConfig, ...action.payload } }

    case 'SET_LSF_LIMIT':
      return {
        ...state,
        lsfConfig: {
          ...state.lsfConfig,
          parallel_job_limits: {
            ...state.lsfConfig.parallel_job_limits,
            [action.payload.flow]: action.payload.limit,
          },
        },
      }

    case 'LOAD_STATE':
      // Merge with initialState so missing array/object fields don't become
      // undefined (a project created with `data: {}` would otherwise leave
      // selectedKits/kitGroups/etc unset and break iterators).
      // pageContext resets — it's ephemeral and the previous project's view
      // state is no longer meaningful.
      return { ...initialState, ...action.payload, fileContext: null, pageContext: {} }

    case 'SET_FILE_CONTEXT':
      return { ...state, fileContext: action.payload }

    case 'CLEAR_FILE_CONTEXT':
      return { ...state, fileContext: null }

    case 'SET_PAGE_CONTEXT_COMPARE':
      return { ...state, pageContext: { ...state.pageContext, compare: action.payload } }

    case 'CLEAR_PAGE_CONTEXT_COMPARE': {
      const { compare: _drop, ...rest } = state.pageContext
      return { ...state, pageContext: rest }
    }

    default:
      return state
  }
}

// ---------- Context ----------

const AppContext = createContext<{
  state: AppState
  dispatch: React.Dispatch<Action>
} | null>(null)

const STORAGE_KEY = 'kit_explorer_state'

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [state, dispatch] = useReducer(reducer, initialState)

  // Load persisted state on mount
  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (saved) {
        const parsed = JSON.parse(saved) as AppState
        dispatch({ type: 'LOAD_STATE', payload: { ...initialState, ...parsed } })
      }
    } catch {
      // ignore
    }
  }, [])

  // Persist state on every change. pageContext is ephemeral — pages republish
  // it on mount, so we strip it from the persisted payload.
  useEffect(() => {
    try {
      const { pageContext: _drop, ...persistable } = state
      localStorage.setItem(STORAGE_KEY, JSON.stringify(persistable))
    } catch {
      // ignore
    }
  }, [state])

  return <AppContext.Provider value={{ state, dispatch }}>{children}</AppContext.Provider>
}

export function useApp() {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useApp must be used inside AppProvider')
  return ctx
}

// ---------- Selectors ----------

export const PATH_FLOWS = new Set(['CROSSFIRE', 'RUNCV', 'VALKIT'])
export const DUAL_PATH_FLOWS = new Set(['PARTIAL_QA'])

// Builds the flows list for one kit in the output JSON.
// Uses the kit's own selected_flows (per-kit explicit selection).
export function buildOutputFlows(
  kit: SelectedKit,
  flowPaths: Record<string, FlowPathConfig>
): string[] {
  const result: string[] = []

  for (const raw of kit.raw_flows) {
    const stripped = raw.replace(/^-/, '').trim()
    const colonIdx = stripped.indexOf(':')
    const flowName = colonIdx >= 0 ? stripped.slice(0, colonIdx) : stripped
    const defaultPath = colonIdx >= 0 ? stripped.slice(colonIdx + 1) : null

    // Use the per-kit explicit selection
    if (!kit.selected_flows.includes(flowName)) continue

    if (PATH_FLOWS.has(flowName)) {
      const override = flowPaths[flowName]?.path
      const resolvedPath = override || defaultPath || ''
      result.push(resolvedPath ? `${flowName}:${resolvedPath}` : flowName)
    } else if (DUAL_PATH_FLOWS.has(flowName)) {
      const cl = flowPaths[flowName]?.cell_list_path ?? ''
      const pl = flowPaths[flowName]?.pvt_list_path ?? ''
      result.push(`${flowName}:CELL_LIST=${cl},PVT_LIST=${pl}`)
    } else {
      result.push(flowName)
    }
  }

  return result
}
