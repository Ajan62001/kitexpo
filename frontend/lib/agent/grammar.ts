// TypeScript mirror of backend/agent/grammar.py — keep in sync.
// The kernel re-validates on the wire; this file just gives the frontend
// a typed view + a single allowlist used by the dispatcher.

export type SideEffect = 'state' | 'api' | 'navigation' | 'readonly'
export type TrustTier = 'auto' | 'confirm' | 'hard_confirm'

export type ActionType =
  // Navigation
  | 'goto_page'
  // Project
  | 'open_project'
  | 'create_project'
  | 'set_project_detail'
  | 'set_pvt_field'
  | 'delete_project'
  // Kit
  | 'scan_path'
  | 'select_kit'
  | 'deselect_kit'
  | 'set_group_kits'
  | 'clear_kits'
  | 'set_views'
  | 'set_qa_flows'
  | 'set_kit_flows'
  | 'set_flow_path'
  // LSF
  | 'set_lsf_queues'
  | 'set_parallel_limit'
  // Run
  | 'submit_run'
  | 'refresh_run'
  | 'set_run_status'
  | 'delete_run'
  // Lib Compare (page-scoped, URL-driven)
  | 'select_compare_cell'
  | 'select_compare_arc'
  | 'select_compare_metric'
  | 'set_compare_view_mode'
  | 'add_compare_corner'
  // Diagnostic
  | 'explain_state'
  // Auth
  | 'logout'

export const ALLOWED_ACTION_TYPES: ReadonlySet<ActionType> = new Set<ActionType>([
  'goto_page',
  'open_project', 'create_project', 'set_project_detail', 'set_pvt_field', 'delete_project',
  'scan_path', 'select_kit', 'deselect_kit', 'set_group_kits', 'clear_kits',
  'set_views', 'set_qa_flows', 'set_kit_flows', 'set_flow_path',
  'set_lsf_queues', 'set_parallel_limit',
  'submit_run', 'refresh_run', 'set_run_status', 'delete_run',
  'select_compare_cell', 'select_compare_arc', 'select_compare_metric',
  'set_compare_view_mode', 'add_compare_corner',
  'explain_state',
  'logout',
])

export const ALLOWED_PAGES: ReadonlySet<string> = new Set([
  'projects', 'kit', 'project', 'lsf', 'run', 'monitor',
  'reports', 'data', 'compare',
])

export interface AgentAction {
  id: string
  type: ActionType
  args: Record<string, unknown>
  side_effect: SideEffect
  trust: TrustTier
  description: string
  rationale?: string
  confidence?: number
}

// Narrow-typed args — used by the dispatcher when it switches on action.type.
// We keep the union here loose because the backend has already validated.

export interface MetaEvent { tier: 'rule' | 'fast' | 'heavy'; model?: string; expected_seconds?: number; reason?: string }
