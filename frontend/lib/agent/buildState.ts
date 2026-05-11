// Build the compact AgentState payload sent to the backend kernel.
// Backend type: backend/agent/context.py :: AgentState

import type { AppState } from '@/lib/store'

export function buildAgentStatePayload(state: AppState) {
  const kit_groups: Record<string, { kit_count: number; view_count: number; kit_names: string[] }> = {}
  for (const [type, group] of Object.entries(state.kitGroups)) {
    kit_groups[type] = {
      kit_count: group.kit_count,
      view_count: group.view_count,
      kit_names: group.kits.map(k => k.name),
    }
  }

  return {
    project_id:         state.projectId,
    project_name:       state.projectName,
    release_path:       state.releasePath,
    available_views:    state.availableViews,
    available_qa_flows: state.availableQaFlows,
    selected_views:     state.selectedViews,
    selected_qa_flows:  state.selectedQaFlows,
    selected_kits:      state.selectedKits.map(k => ({
      name: k.name,
      type: k.type,
      selected_flows: k.selected_flows,
    })),
    kit_groups,
    flow_paths:         state.flowPaths as Record<string, Record<string, string>>,
    project_details:    state.projectDetails as unknown as Record<string, unknown>,
    pvt_list_checker:   state.pvtListChecker as unknown as Record<string, unknown>,
    lsf_config:         state.lsfConfig as unknown as Record<string, unknown>,
    page_context:       state.pageContext as unknown as Record<string, unknown>,
  }
}
