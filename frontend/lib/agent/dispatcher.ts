'use client'

// Routes an AgentAction from the kernel to its execution path:
// state dispatch, API call, or navigation. Validates trust tier and rejects
// any action whose `type` is not in the allowlist (mirror of backend).
//
// For v1, `confirm` actions go through window.confirm. The plan-card UX
// (AGENT_DESIGN.md §6.1) is Step 4 in the build plan and will replace this.

import { ALLOWED_ACTION_TYPES, type AgentAction, type ActionType } from './grammar'
import { trustFor } from './trust'
import {
  apiSearchKits, apiGetProject, apiCreateProject, apiDeleteProject,
  apiSubmitRun, apiRefreshRun, apiPatchRunStatus, apiDeleteRun,
} from '@/lib/api'

// ---------- Surface contract ----------

export interface DispatcherSurface {
  /** Reducer dispatch from useApp(). */
  dispatch: (action: any) => void
  /** Read latest state (use a ref to avoid stale closures). */
  getState: () => any
  /** Push a new path. */
  navigate: (path: string) => void
  /** Surface a one-line outcome for the user (toast / chat system msg). */
  notify: (msg: string) => void
  /** Surface a one-line error. */
  notifyError?: (msg: string) => void
}

export interface ApplyResult {
  applied: AgentAction[]
  skipped: { action: AgentAction; reason: string }[]
}

// ---------- Public entry ----------

/**
 * Apply a list of actions in order. Auto-tier executes immediately;
 * confirm-tier prompts via window.confirm; hard_confirm prompts twice with a
 * typed phrase. Stops on first failure unless caller drives one at a time.
 */
export async function applyActions(
  actions: AgentAction[],
  surface: DispatcherSurface,
): Promise<ApplyResult> {
  const applied: AgentAction[] = []
  const skipped: { action: AgentAction; reason: string }[] = []

  for (const action of actions) {
    // Allowlist check — never trust the wire.
    if (!ALLOWED_ACTION_TYPES.has(action.type as ActionType)) {
      skipped.push({ action, reason: 'unknown action type' })
      continue
    }
    // Re-derive trust locally — never trust the wire's trust tag either.
    const [, trust] = trustFor(action.type as ActionType)

    if (trust === 'confirm') {
      const ok = window.confirm(`Run: ${action.description}?`)
      if (!ok) { skipped.push({ action, reason: 'user declined' }); continue }
    } else if (trust === 'hard_confirm') {
      const phrase = expectedConfirmPhrase(action.type as ActionType)
      const got = window.prompt(
        `${action.description}\n\nThis is a destructive or irreversible action.\nType "${phrase}" to confirm:`,
      )
      if (got !== phrase) { skipped.push({ action, reason: 'confirmation phrase mismatch' }); continue }
    }

    try {
      await execute(action, surface)
      applied.push(action)
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'execution failed'
      surface.notifyError?.(msg) ?? surface.notify(`Error: ${msg}`)
      skipped.push({ action, reason: msg })
    }
  }

  return { applied, skipped }
}


function expectedConfirmPhrase(t: ActionType): string {
  if (t === 'submit_run') return 'submit'
  if (t === 'delete_project' || t === 'delete_run') return 'delete'
  return 'confirm'
}


// Build a /explorer/compare URL, merging the new params over whatever is
// already on the URL. Lets a sequence of compare-state actions accumulate
// (e.g. select_cell then select_arc) without dropping earlier params before
// the compare page has consumed them.
function navigateCompare(updates: Record<string, string>, navigate: (path: string) => void): void {
  const params = new URLSearchParams()
  if (typeof window !== 'undefined' && window.location.pathname.endsWith('/explorer/compare')) {
    new URLSearchParams(window.location.search).forEach((v, k) => params.set(k, v))
  }
  for (const [k, v] of Object.entries(updates)) params.set(k, v)
  const qs = params.toString()
  navigate(`/explorer/compare${qs ? `?${qs}` : ''}`)
}


// ---------- Per-action execution ----------

async function execute(a: AgentAction, surface: DispatcherSurface): Promise<void> {
  const { dispatch, getState, navigate, notify } = surface
  const args = a.args as any

  switch (a.type) {
    // ── Navigation ────────────────────────────────────────────────────
    case 'goto_page': {
      navigate(`/explorer/${String(args.page)}`)
      notify(`Opened ${args.page} page`)
      return
    }

    // ── Project ───────────────────────────────────────────────────────
    case 'open_project': {
      const proj = await apiGetProject(Number(args.id))
      dispatch({
        type: 'LOAD_STATE',
        payload: { ...proj.data, projectId: proj.id, projectName: proj.name },
      })
      notify(`Opened project: ${proj.name}`)
      return
    }
    case 'create_project': {
      const proj = await apiCreateProject(String(args.name), {})
      dispatch({ type: 'SET_PROJECT_META', payload: { projectId: proj.id, projectName: proj.name } })
      notify(`Created project: ${proj.name}`)
      return
    }
    case 'set_project_detail': {
      dispatch({ type: 'SET_PROJECT', payload: { [args.field]: String(args.value) } })
      notify(`${args.field} = ${args.value}`)
      return
    }
    case 'set_pvt_field': {
      dispatch({ type: 'SET_PVT', payload: { [args.field]: String(args.value) } })
      notify(`PVT ${args.field} = ${args.value}`)
      return
    }
    case 'delete_project': {
      await apiDeleteProject(Number(args.id))
      notify(`Deleted project #${args.id}`)
      return
    }

    // ── Kit ───────────────────────────────────────────────────────────
    case 'scan_path': {
      const result = await apiSearchKits(String(args.path))
      dispatch({
        type: 'SET_RELEASE_DATA',
        payload: {
          path: String(args.path),
          views: result.views,
          qaFlows: result.qa_flows,
          kitGroups: result.kit_groups,
        },
      })
      notify(`Scanned ${args.path} — ${Object.keys(result.kit_groups).length} kit type(s)`)
      return
    }
    case 'select_kit': {
      const s = getState()
      if (s.selectedKits.find((k: any) => k.name === args.name)) return
      for (const [type, group] of Object.entries(s.kitGroups) as [string, any][]) {
        const kit = group.kits.find((k: any) => k.name === args.name)
        if (kit) {
          dispatch({ type: 'TOGGLE_KIT', payload: { name: kit.name, type, raw_flows: kit.raw_flows, selected_flows: [] } })
          notify(`+ kit: ${args.name}`)
          return
        }
      }
      throw new Error(`Kit not found: ${args.name}`)
    }
    case 'deselect_kit': {
      const s = getState()
      const ex = s.selectedKits.find((k: any) => k.name === args.name)
      if (!ex) return
      dispatch({ type: 'TOGGLE_KIT', payload: ex })
      notify(`- kit: ${args.name}`)
      return
    }
    case 'set_group_kits': {
      const s = getState()
      const group = s.kitGroups[args.type]
      if (!group) throw new Error(`Unknown kit type: ${args.type}`)
      const kits = group.kits.map((k: any) => ({
        name: k.name, type: args.type, raw_flows: k.raw_flows, selected_flows: [],
      }))
      dispatch({ type: 'SET_KITS_FOR_GROUP', payload: { type: args.type, kits, select: !!args.select } })
      notify(`${args.select ? 'Selected' : 'Deselected'} all ${args.type} kits (${kits.length})`)
      return
    }
    case 'clear_kits': {
      dispatch({ type: 'CLEAR_KITS' })
      notify('Cleared all kit selections')
      return
    }
    case 'set_views': {
      dispatch({ type: 'SET_ALL_VIEWS', payload: args.views })
      notify(`${args.views.length} view(s) selected`)
      return
    }
    case 'set_qa_flows': {
      dispatch({ type: 'SET_ALL_QA_FLOWS', payload: args.flows })
      notify(`${args.flows.length} QA flow(s) selected`)
      return
    }
    case 'set_kit_flows': {
      const s = getState()
      // If kit isn't selected yet, select it first.
      if (!s.selectedKits.find((k: any) => k.name === args.kitName)) {
        for (const [type, group] of Object.entries(s.kitGroups) as [string, any][]) {
          const kit = group.kits.find((k: any) => k.name === args.kitName)
          if (kit) {
            dispatch({ type: 'TOGGLE_KIT', payload: { name: kit.name, type, raw_flows: kit.raw_flows, selected_flows: [] } })
            break
          }
        }
      }
      dispatch({ type: 'SET_KIT_FLOWS', payload: { kitName: args.kitName, flows: args.flows } })
      notify(`${args.kitName} → ${args.flows.join(', ') || 'no flows'}`)
      return
    }
    case 'set_flow_path': {
      dispatch({ type: 'SET_FLOW_PATH', payload: { flow: args.flow, config: args.config } })
      const summary = args.config.path
        ?? `cell=${args.config.cell_list_path ?? '?'} pvt=${args.config.pvt_list_path ?? '?'}`
      notify(`${args.flow} path: ${summary}`)
      return
    }

    // ── LSF ───────────────────────────────────────────────────────────
    case 'set_lsf_queues': {
      dispatch({ type: 'SET_LSF', payload: { queues: args.queues } })
      notify(`LSF queues: ${args.queues.join(', ')}`)
      return
    }
    case 'set_parallel_limit': {
      dispatch({ type: 'SET_LSF_LIMIT', payload: { flow: args.flow, limit: args.limit } })
      notify(`${args.flow} parallel limit = ${args.limit}`)
      return
    }

    // ── Run ───────────────────────────────────────────────────────────
    case 'submit_run': {
      const s = getState()
      if (!s.projectId) throw new Error('No active project')
      const r = await apiSubmitRun({
        project_id: s.projectId,
        release_path: s.releasePath,
        selected_kits: s.selectedKits.map((k: any) => ({ name: k.name, type: k.type, selected_flows: k.selected_flows })),
        selected_views: s.selectedViews,
        selected_qa_flows: s.selectedQaFlows,
        flow_paths: s.flowPaths,
        project_details: s.projectDetails,
        pvt_list_checker: s.pvtListChecker,
        lsf_config: s.lsfConfig,
      })
      notify(`Submitted run #${r.run_id} (${r.kit_count} kits, ${r.flow_count} flows)`)
      return
    }
    case 'refresh_run': {
      await apiRefreshRun(Number(args.id))
      notify(`Refreshed run #${args.id}`)
      return
    }
    case 'set_run_status': {
      await apiPatchRunStatus(Number(args.id), String(args.kit), String(args.flow), String(args.status))
      notify(`${args.kit}/${args.flow} → ${args.status}`)
      return
    }
    case 'delete_run': {
      await apiDeleteRun(Number(args.id))
      notify(`Deleted run #${args.id}`)
      return
    }

    // ── Lib Compare (URL-param deep links) ────────────────────────────
    // The compare page reads these on mount / param change, applies them to
    // its local state, then clears them from the URL. Multiple actions in a
    // turn merge into the same query string so nothing is lost.
    case 'select_compare_cell': {
      navigateCompare({ cell: String(args.cell) }, navigate)
      notify(`Opening ${args.cell} in Lib Compare`)
      return
    }
    case 'select_compare_arc': {
      const kind = String(args.kind)
      const key = kind === 'power' ? 'powerArc' : 'timingArc'
      navigateCompare({ [key]: String(args.arc_key), tab: kind }, navigate)
      notify(`${kind} arc: ${args.arc_key}`)
      return
    }
    case 'select_compare_metric': {
      const kind = String(args.kind)
      const key = kind === 'power' ? 'powerMetric' : 'timingMetric'
      navigateCompare({ [key]: String(args.metric), tab: kind }, navigate)
      notify(`${kind} metric: ${args.metric}`)
      return
    }
    case 'set_compare_view_mode': {
      navigateCompare({ view: String(args.mode) }, navigate)
      notify(`View: ${args.mode}`)
      return
    }
    case 'add_compare_corner': {
      const params: Record<string, string> = { addCorner: String(args.file_path) }
      if (args.label) params.addLabel = String(args.label)
      navigateCompare(params, navigate)
      notify(`Adding corner ${args.label ?? args.file_path}`)
      return
    }

    // ── Diagnostic ────────────────────────────────────────────────────
    case 'explain_state': {
      // No-op on the dispatcher — the streamed text reply already explained.
      return
    }

    // ── Auth ──────────────────────────────────────────────────────────
    case 'logout': {
      dispatch({ type: 'LOGOUT' })
      navigate('/login')
      notify('Logged out')
      return
    }

    default: {
      throw new Error(`Unhandled action type: ${(a as AgentAction).type}`)
    }
  }
}
