// Mirror of backend/agent/trust.py — keep in sync.
// The frontend re-validates trust before executing an action; we never trust
// a side_effect/trust value sent from the wire.

import type { ActionType, SideEffect, TrustTier } from './grammar'

export const TRUST_TABLE: Readonly<Record<ActionType, [SideEffect, TrustTier]>> = {
  goto_page:          ['navigation', 'auto'],

  open_project:       ['api',        'confirm'],
  create_project:     ['api',        'confirm'],
  set_project_detail: ['state',      'auto'],
  set_pvt_field:      ['state',      'auto'],
  delete_project:     ['api',        'hard_confirm'],

  scan_path:          ['api',        'confirm'],
  select_kit:         ['state',      'auto'],
  deselect_kit:       ['state',      'auto'],
  set_group_kits:     ['state',      'auto'],
  clear_kits:         ['state',      'confirm'],
  set_views:          ['state',      'auto'],
  set_qa_flows:       ['state',      'auto'],
  set_kit_flows:      ['state',      'auto'],
  set_flow_path:      ['state',      'auto'],

  set_lsf_queues:     ['state',      'auto'],
  set_parallel_limit: ['state',      'auto'],

  submit_run:         ['api',        'hard_confirm'],
  refresh_run:        ['api',        'auto'],
  set_run_status:     ['api',        'confirm'],
  delete_run:         ['api',        'hard_confirm'],

  select_compare_cell:   ['navigation', 'auto'],
  select_compare_arc:    ['navigation', 'auto'],
  select_compare_metric: ['navigation', 'auto'],
  set_compare_view_mode: ['navigation', 'auto'],
  add_compare_corner:    ['navigation', 'confirm'],

  explain_state:      ['readonly',   'auto'],

  logout:             ['state',      'confirm'],
}

export function trustFor(type: ActionType): [SideEffect, TrustTier] {
  return TRUST_TABLE[type]
}
