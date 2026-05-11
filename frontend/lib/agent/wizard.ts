// Wizard / guided-setup state machine.
//
// The wizard walks the user through the Kit Explorer flow step by step.
// It is deterministic — each step has an `isComplete(state)` predicate
// based on AppState, plus a fixed page it lives on. The runner picks the
// first incomplete step, navigates there, and asks the user for whatever
// is missing. Free-text answers are routed through /api/agent/suggest
// (rules-only) so the wizard never relies on the LLM for correctness.

import { PATH_FLOWS, DUAL_PATH_FLOWS, type AppState } from '@/lib/store'
import type { AgentAction } from './grammar'

export interface QuickPick {
  /** Label shown on the chip. */
  label: string
  /** Actions to dispatch when the user clicks this pick. */
  actions: AgentAction[]
}

export interface WizardStep {
  id: string
  title: string
  /** Page name (without `/explorer/` prefix). The wizard navigates here on entry. */
  page: string
  /** Returns true once the step's required state is in place. */
  isComplete: (state: AppState) => boolean
  /** One-line description of what this step accomplishes. */
  description: (state: AppState) => string
  /** What to show the user. Either a question to answer, or instructions only. */
  questionText: (state: AppState) => string
  /** Optional input placeholder. */
  inputPlaceholder?: (state: AppState) => string
  /** Whether free-text input is enabled. Some steps are quick-pick only. */
  acceptsFreeText: boolean
  /** Quick-pick chips. Each provides ready-to-dispatch actions. */
  quickPicks: (state: AppState) => QuickPick[]
  /**
   * Map a free-text answer to actions WITHOUT calling the backend. Some steps
   * (e.g. release path) need a single, simple shape we can build directly.
   * Return [] to fall back to /api/agent/suggest.
   */
  acceptFreeText?: (answer: string, state: AppState) => AgentAction[]
  /** True if this step should be visible even when complete (e.g. final submit). */
  alwaysShow?: boolean
}

// ---------- Step definitions ----------

function mkAction(type: string, args: Record<string, unknown>, description: string): AgentAction {
  return {
    id: Math.random().toString(36).slice(2, 14),
    type: type as AgentAction['type'],
    args,
    side_effect: 'state',
    trust: 'auto',
    description,
  }
}

const MINIMAL_FLOWS = ['DATASHEETCHECKER', 'NDM_GENERATION', 'VALKIT']
const REC_CUSTOMER_FLOWS = ['DATASHEETCHECKER', 'NDM_GENERATION', 'VALKIT', 'VVK', 'CROSSFIRE']

export const WIZARD_STEPS: WizardStep[] = [
  {
    id: 'project',
    title: 'Project',
    page: 'projects',
    isComplete: (s) => s.projectId != null,
    description: (s) =>
      s.projectId == null
        ? 'Open an existing project or create a new one.'
        : `Active project: ${s.projectName}`,
    questionText: () => 'Type a name to create a new project, or click an existing one in the list:',
    inputPlaceholder: () => 'New project name',
    acceptsFreeText: true,
    quickPicks: () => [],   // existing projects are the table on the page itself
    acceptFreeText: (answer) =>
      answer.trim()
        ? [mkAction('create_project', { name: answer.trim() }, `Create project '${answer.trim()}'`)]
        : [],
  },

  {
    id: 'release_path',
    title: 'Release path',
    page: 'kit',
    isComplete: (s) => !!s.releasePath && Object.keys(s.kitGroups).length > 0,
    description: (s) =>
      s.releasePath
        ? `Scanned: ${s.releasePath} (${Object.keys(s.kitGroups).length} kit type(s))`
        : 'Tell the agent where your release directory lives.',
    questionText: () => 'What is the release directory path?',
    inputPlaceholder: () => '/proj/.../release/v2',
    acceptsFreeText: true,
    quickPicks: () => [],
    acceptFreeText: (answer) =>
      answer.trim()
        ? [mkAction('scan_path', { path: answer.trim() }, `Scan kits at ${answer.trim()}`)]
        : [],
  },

  {
    id: 'kit_selection',
    title: 'Kit selection',
    page: 'kit',
    isComplete: (s) => s.selectedKits.length > 0,
    description: (s) =>
      s.selectedKits.length > 0
        ? `${s.selectedKits.length} kit(s) selected`
        : 'Pick which kits to qualify.',
    questionText: () =>
      'Which kits? Pick a group below, or type something like "select FLK_top_v1".',
    inputPlaceholder: () => 'e.g. select all FLK kits',
    acceptsFreeText: true,
    quickPicks: (s) => {
      const picks: QuickPick[] = []
      for (const type of Object.keys(s.kitGroups)) {
        const g = s.kitGroups[type]
        picks.push({
          label: `Select all ${type} (${g.kit_count})`,
          actions: [mkAction(
            'set_group_kits',
            { type, select: true },
            `Select all ${type} kits`,
          )],
        })
      }
      return picks
    },
  },

  {
    id: 'qa_flows',
    title: 'QA flows',
    page: 'kit',
    isComplete: (s) => s.selectedQaFlows.length > 0,
    description: (s) =>
      s.selectedQaFlows.length > 0
        ? `${s.selectedQaFlows.length} flow(s): ${s.selectedQaFlows.join(', ')}`
        : 'Choose which QA flows to run.',
    questionText: () => 'Which QA flows? Quick presets below, or type "enable CROSSFIRE and RUNCV".',
    inputPlaceholder: () => 'e.g. enable CROSSFIRE',
    acceptsFreeText: true,
    quickPicks: (s) => {
      const all = s.availableQaFlows
      const minimal = MINIMAL_FLOWS.filter((f) => all.includes(f))
      const customer = REC_CUSTOMER_FLOWS.filter((f) => all.includes(f))
      const picks: QuickPick[] = []
      if (all.length > 0) {
        picks.push({
          label: `All flows (${all.length})`,
          actions: [mkAction('set_qa_flows', { flows: all }, 'Enable all QA flows')],
        })
      }
      if (minimal.length > 0) {
        picks.push({
          label: `Minimal (${minimal.length})`,
          actions: [mkAction('set_qa_flows', { flows: minimal }, `Set minimal flows: ${minimal.join(', ')}`)],
        })
      }
      if (customer.length > 0 && customer.length !== all.length) {
        picks.push({
          label: `Customer release (${customer.length})`,
          actions: [mkAction('set_qa_flows', { flows: customer }, `Set customer flows: ${customer.join(', ')}`)],
        })
      }
      return picks
    },
  },

  {
    id: 'views',
    title: 'Views',
    page: 'kit',
    isComplete: (s) => s.selectedViews.length > 0,
    description: (s) =>
      s.selectedViews.length > 0
        ? `${s.selectedViews.length} view(s) selected`
        : 'Pick which views to qualify.',
    questionText: () => 'Which views to include?',
    inputPlaceholder: () => 'e.g. select view1',
    acceptsFreeText: true,
    quickPicks: (s) => {
      const picks: QuickPick[] = []
      if (s.availableViews.length > 0) {
        picks.push({
          label: `All views (${s.availableViews.length})`,
          actions: [mkAction('set_views', { views: s.availableViews }, 'Select all views')],
        })
      }
      return picks
    },
  },

  {
    id: 'flow_paths',
    title: 'Flow paths',
    page: 'kit',
    isComplete: (s) => {
      // Every selected path-flow must have a path configured.
      for (const flow of s.selectedQaFlows) {
        if (PATH_FLOWS.has(flow)) {
          if (!s.flowPaths[flow]?.path) return false
        } else if (DUAL_PATH_FLOWS.has(flow)) {
          const cfg = s.flowPaths[flow]
          if (!cfg?.cell_list_path || !cfg?.pvt_list_path) return false
        }
      }
      return true
    },
    description: (s) => {
      const missing = nextPathToConfigure(s)
      return missing
        ? `Missing path for ${missing}`
        : 'All selected path-flows have paths configured.'
    },
    questionText: (s) => {
      const flow = nextPathToConfigure(s)
      if (!flow) return 'All paths set.'
      if (DUAL_PATH_FLOWS.has(flow)) {
        return `${flow} needs both CELL_LIST and PVT_LIST paths. Type "cell=/x pvt=/y".`
      }
      return `Set the ${flow} path:`
    },
    inputPlaceholder: (s) => {
      const flow = nextPathToConfigure(s) ?? ''
      return DUAL_PATH_FLOWS.has(flow)
        ? 'cell=/path/to/cell pvt=/path/to/pvt'
        : '/path/to/' + flow.toLowerCase()
    },
    acceptsFreeText: true,
    quickPicks: () => [],
    acceptFreeText: (answer, s) => {
      const flow = nextPathToConfigure(s)
      if (!flow) return []
      const text = answer.trim()
      if (!text) return []
      if (DUAL_PATH_FLOWS.has(flow)) {
        // Parse "cell=/x pvt=/y"
        const cellMatch = text.match(/cell\s*=\s*(\S+)/i)
        const pvtMatch = text.match(/pvt\s*=\s*(\S+)/i)
        if (!cellMatch || !pvtMatch) return []
        return [mkAction(
          'set_flow_path',
          { flow, config: { cell_list_path: cellMatch[1], pvt_list_path: pvtMatch[1] } },
          `${flow} cell=${cellMatch[1]} pvt=${pvtMatch[1]}`,
        )]
      }
      return [mkAction(
        'set_flow_path',
        { flow, config: { path: text } },
        `${flow} path = ${text}`,
      )]
    },
  },

  {
    id: 'project_meta',
    title: 'Project metadata',
    page: 'project',
    isComplete: (s) => !!s.projectDetails.tech && !!s.projectDetails.customer,
    description: (s) => {
      const missing: string[] = []
      if (!s.projectDetails.tech) missing.push('tech')
      if (!s.projectDetails.customer) missing.push('customer')
      return missing.length === 0
        ? `tech=${s.projectDetails.tech}, customer=${s.projectDetails.customer}`
        : `Need: ${missing.join(', ')}`
    },
    questionText: (s) => {
      if (!s.projectDetails.tech) return 'What technology node? (e.g. "set tech to N3")'
      if (!s.projectDetails.customer) return 'Which customer? (e.g. "set customer to ACME")'
      return 'All required project metadata set.'
    },
    inputPlaceholder: (s) => {
      if (!s.projectDetails.tech) return 'set tech to N3'
      return 'set customer to ACME'
    },
    acceptsFreeText: true,
    quickPicks: () => [],
    // free text is parsed via /api/agent/suggest (rules cover "set tech / customer to X")
  },

  {
    id: 'lsf',
    title: 'LSF queues',
    page: 'lsf',
    isComplete: (s) => s.lsfConfig.queues.length > 0,
    description: (s) =>
      s.lsfConfig.queues.length > 0
        ? `Queues: ${s.lsfConfig.queues.join(', ')}`
        : 'Add at least one LSF queue.',
    questionText: () => 'Which LSF queue should jobs run on?',
    inputPlaceholder: () => 'add queue normal',
    acceptsFreeText: true,
    quickPicks: () => [
      { label: 'Use "normal"',     actions: [mkAction('set_lsf_queues', { queues: ['normal'] }, 'LSF queue = normal')] },
      { label: 'Use "lsf_long"',   actions: [mkAction('set_lsf_queues', { queues: ['lsf_long'] }, 'LSF queue = lsf_long')] },
    ],
  },

  {
    id: 'submit',
    title: 'Submit',
    page: 'run',
    alwaysShow: true,
    isComplete: () => false,   // wizard never auto-skips submit
    description: () => 'Ready to submit the run.',
    questionText: () => 'Click Submit when you are ready. The agent will ask for confirmation.',
    acceptsFreeText: false,
    quickPicks: () => [
      { label: 'Submit run', actions: [mkAction('submit_run', {}, 'Submit the run')] },
    ],
  },
]


// ---------- Runner helpers ----------

export function findActiveStep(state: AppState): WizardStep {
  for (const step of WIZARD_STEPS) {
    if (step.alwaysShow) continue   // skip alwaysShow during normal traversal
    if (!step.isComplete(state)) return step
  }
  // All non-alwaysShow steps complete → show the first alwaysShow (Submit).
  return WIZARD_STEPS.find((s) => s.alwaysShow) ?? WIZARD_STEPS[WIZARD_STEPS.length - 1]
}

export function nextPathToConfigure(state: AppState): string | null {
  for (const flow of state.selectedQaFlows) {
    if (PATH_FLOWS.has(flow) && !state.flowPaths[flow]?.path) return flow
    if (DUAL_PATH_FLOWS.has(flow)) {
      const cfg = state.flowPaths[flow]
      if (!cfg?.cell_list_path || !cfg?.pvt_list_path) return flow
    }
  }
  return null
}

export function progressFor(state: AppState): { done: number; total: number } {
  const traversal = WIZARD_STEPS.filter((s) => !s.alwaysShow)
  const done = traversal.filter((s) => s.isComplete(state)).length
  return { done, total: traversal.length }
}
