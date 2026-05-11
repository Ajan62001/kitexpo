const BASE = '/api'
// Streaming endpoints must bypass the Next.js proxy (which buffers SSE responses)
// and call the backend directly.
const STREAM_BASE = (process.env.NEXT_PUBLIC_BACKEND_URL ?? 'http://localhost:8000') + '/api'

function getToken(): string | null {
  try {
    const s = localStorage.getItem('kit_explorer_state')
    if (s) return JSON.parse(s).token
  } catch { }
  return null
}

function authHeaders(): HeadersInit {
  const token = getToken()
  return token ? { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json' }
}

async function* readSSE(res: Response): AsyncGenerator<string> {
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue
      const data = line.slice(6).trim()
      if (data === '[DONE]') return
      try {
        const parsed = JSON.parse(data)
        if (parsed.error) throw new Error(parsed.error)
        if (parsed.text) yield parsed.text
      } catch (e) {
        if (!(e instanceof SyntaxError)) throw e
      }
    }
  }
}

async function handleResponse(res: Response) {
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'Unknown error' }))
    throw new Error(err.detail || 'Request failed')
  }
  return res.json()
}

export async function apiRegister(data: {
  first_name: string; last_name: string; knox_id: string; password: string; password_confirmation: string
}) {
  const res = await fetch(`${BASE}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  })
  return handleResponse(res)
}

export async function apiLogin(knox_id: string, password: string) {
  const res = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ knox_id, password }),
  })
  return handleResponse(res)
}

export async function apiMe() {
  const res = await fetch(`${BASE}/auth/me`, { headers: authHeaders() })
  return handleResponse(res)
}

export async function apiSearchKits(path: string) {
  const res = await fetch(`${BASE}/kits/search`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ path }),
  })
  return handleResponse(res)
}

export async function apiListProjects() {
  const res = await fetch(`${BASE}/projects`, { headers: authHeaders() })
  return handleResponse(res)
}

export async function apiGetProject(id: number) {
  const res = await fetch(`${BASE}/projects/${id}`, { headers: authHeaders() })
  return handleResponse(res)
}

export async function apiCreateProject(name: string, data: unknown) {
  const res = await fetch(`${BASE}/projects`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ name, data }),
  })
  return handleResponse(res)
}

export async function apiUpdateProject(id: number, name: string, data: unknown) {
  const res = await fetch(`${BASE}/projects/${id}`, {
    method: 'PUT',
    headers: authHeaders(),
    body: JSON.stringify({ name, data }),
  })
  return handleResponse(res)
}

export async function apiCopyProject(id: number) {
  const res = await fetch(`${BASE}/projects/${id}/copy`, {
    method: 'POST',
    headers: authHeaders(),
  })
  return handleResponse(res)
}

export async function apiDeleteProject(id: number) {
  const res = await fetch(`${BASE}/projects/${id}`, {
    method: 'DELETE',
    headers: authHeaders(),
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'Delete failed' }))
    throw new Error(err.detail)
  }
}

export async function apiCreateRun(projectId: number, payload: { run_job_path: string; kits_flows: Record<string, string[]> }) {
  const res = await fetch(`${BASE}/projects/${projectId}/runs`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify(payload),
  })
  return handleResponse(res)
}

export async function apiListRuns(projectId: number) {
  const res = await fetch(`${BASE}/projects/${projectId}/runs`, { headers: authHeaders() })
  return handleResponse(res)
}

export async function apiRefreshRun(runId: number) {
  const res = await fetch(`${BASE}/runs/${runId}/refresh`, { method: 'POST', headers: authHeaders() })
  return handleResponse(res)
}

export async function apiPatchRunStatus(runId: number, kit: string, flow: string, status: string) {
  const res = await fetch(`${BASE}/runs/${runId}/status`, {
    method: 'PATCH',
    headers: authHeaders(),
    body: JSON.stringify({ kit, flow, status }),
  })
  return handleResponse(res)
}

export async function apiDeleteRun(runId: number) {
  const res = await fetch(`${BASE}/runs/${runId}`, { method: 'DELETE', headers: authHeaders() })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'Delete failed' }))
    throw new Error(err.detail)
  }
}

export async function apiOllamaStatus() {
  const res = await fetch(`${BASE}/ollama/status`, { headers: authHeaders() })
  return handleResponse(res)
}

// ─── Agent kernel ──────────────────────────────────────────────────────────

export type AgentSSEEvent =
  | { kind: 'meta';    tier: 'rule' | 'fast' | 'heavy'; model?: string; expected_seconds?: number; reason?: string }
  | { kind: 'text';    text: string }
  | { kind: 'actions'; actions: Record<string, unknown>[] }
  | { kind: 'error';   error: string }
  | { kind: 'done' }

async function* readAgentSSE(res: Response): AsyncGenerator<AgentSSEEvent> {
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue
      const data = line.slice(6).trim()
      if (data === '[DONE]') return
      try {
        const parsed = JSON.parse(data) as Record<string, unknown>
        if ('text' in parsed && typeof parsed.text === 'string') {
          yield { kind: 'text', text: parsed.text }
        } else if ('meta' in parsed && parsed.meta && typeof parsed.meta === 'object') {
          const m = parsed.meta as { tier: 'rule' | 'fast' | 'heavy'; model?: string; expected_seconds?: number; reason?: string }
          yield { kind: 'meta', tier: m.tier, model: m.model, expected_seconds: m.expected_seconds, reason: m.reason }
        } else if ('actions' in parsed && Array.isArray(parsed.actions)) {
          yield { kind: 'actions', actions: parsed.actions as Record<string, unknown>[] }
        } else if ('error' in parsed && typeof parsed.error === 'string') {
          yield { kind: 'error', error: parsed.error }
        } else if ('done' in parsed && parsed.done) {
          yield { kind: 'done' }
        }
      } catch (e) {
        if (!(e instanceof SyntaxError)) throw e
      }
    }
  }
}

export interface AgentTurnRequest {
  user_message: string
  page?: string
  state: Record<string, unknown>
  run_id?: number | null
  history?: { role: string; content: string }[]
  mode?: 'chat' | 'palette'
  force_tier?: 'fast' | 'heavy'
}

export async function* apiAgentTurn(req: AgentTurnRequest): AsyncGenerator<AgentSSEEvent> {
  const res = await fetch(`${STREAM_BASE}/agent/turn`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify(req),
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'Agent turn failed' }))
    throw new Error(err.detail)
  }
  yield* readAgentSSE(res)
}

export async function apiAgentSuggest(req: {
  page: string
  state: Record<string, unknown>
  user_message?: string
  run_id?: number | null
}): Promise<{ actions: Record<string, unknown>[] }> {
  const res = await fetch(`${BASE}/agent/suggest`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify(req),
  })
  if (!res.ok) return { actions: [] }
  return handleResponse(res)
}


export async function* apiKitChatStream(
  messages: { role: string; content: string }[],
  context: {
    release_path?: string
    available_kits?: Record<string, string[]>
    selected_kits?: { name: string; type: string; selected_flows: string[] }[]
    available_flows?: string[]
    selected_flows?: string[]
    available_views?: string[]
    selected_views?: string[]
    flow_paths?: Record<string, { path?: string; cell_list_path?: string; pvt_list_path?: string }>
    project_tech?: string
    project_customer?: string
  },
  model?: string
): AsyncGenerator<string> {
  const res = await fetch(`${STREAM_BASE}/kits/chat`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ messages, context, model }),
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'Chat failed' }))
    throw new Error(err.detail)
  }
  yield* readSSE(res)
}

export async function apiExtractKitActions(
  userMessage: string,
  assistantMessage: string,
  context: Parameters<typeof apiKitChatStream>[1]
): Promise<Record<string, string[]>> {
  const res = await fetch(`${BASE}/kits/extract-actions`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ user_message: userMessage, assistant_message: assistantMessage, context }),
  })
  if (!res.ok) return {}
  const data = await res.json().catch(() => ({}))
  return data.actions ?? {}
}

export async function* apiFilesChatStream(
  messages: { role: string; content: string }[],
  context: {
    file_path?: string
    file_name?: string
    content?: string | null
    is_partial?: boolean
  },
  model?: string
): AsyncGenerator<string> {
  const res = await fetch(`${STREAM_BASE}/files/chat`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ messages, context, model }),
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'Chat failed' }))
    throw new Error(err.detail)
  }
  yield* readSSE(res)
}

export async function apiAiStatus() {
  const res = await fetch(`${BASE}/ai/status`, { headers: authHeaders() })
  return handleResponse(res)
}

export async function* apiChatStream(
  runId: number,
  messages: { role: string; content: string }[]
): AsyncGenerator<string> {
  const res = await fetch(`${STREAM_BASE}/runs/${runId}/chat`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ messages }),
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'Chat failed' }))
    throw new Error(err.detail)
  }
  yield* readSSE(res)
}

export async function apiDownloadJson(payload: {
  release_path: string
  views: string[]
  kits: Record<string, string[]>
  project_details: Record<string, string>
  pvt_list_checker?: Record<string, string>
  run_controller: Record<string, unknown>
}) {
  const res = await fetch(`${BASE}/download-json`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify(payload),
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'Download failed' }))
    throw new Error(err.detail)
  }
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 'run_controller.json'
  a.click()
  URL.revokeObjectURL(url)
}

export async function apiGetRunToken(): Promise<{ token: string | null; command: string; system_host: string }> {
  const res = await fetch(`${BASE}/user/run-token`, { headers: authHeaders() })
  return handleResponse(res)
}

export async function apiSaveRunToken(token: string) {
  const res = await fetch(`${BASE}/user/run-token`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ token }),
  })
  return handleResponse(res)
}

export async function apiDeleteRunToken() {
  const res = await fetch(`${BASE}/user/run-token`, { method: 'DELETE', headers: authHeaders() })
  return handleResponse(res)
}

export async function apiCheckAlive(): Promise<{ ok: boolean; status_code: number | null; message: string }> {
  const res = await fetch(`${BASE}/run/alive`, { headers: authHeaders() })
  return handleResponse(res)
}

export async function apiSubmitRun(payload: {
  project_id: number
  release_path: string
  selected_kits: { name: string; type: string; selected_flows: string[] }[]
  selected_views: string[]
  selected_qa_flows: string[]
  flow_paths: Record<string, { path?: string; cell_list_path?: string; pvt_list_path?: string }>
  project_details: Record<string, string>
  pvt_list_checker: Record<string, string>
  lsf_config: { queues: string[]; parallel_job_limits: Record<string, number> }
}): Promise<{ run_id: number; kit_count: number; flow_count: number }> {
  const res = await fetch(`${BASE}/run/submit`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify(payload),
  })
  return handleResponse(res)
}

export async function apiGetRun(runId: number) {
  const res = await fetch(`${BASE}/runs/${runId}`, { headers: authHeaders() })
  return handleResponse(res)
}

export interface DirEntry {
  name: string
  type: 'file' | 'dir'
  path: string
  ext?: string
  size?: number
  has_children?: boolean
}

export async function apiBrowse(path: string): Promise<{ path: string; items: DirEntry[] }> {
  const res = await fetch(`${BASE}/browse?path=${encodeURIComponent(path)}`, { headers: authHeaders() })
  return handleResponse(res)
}

export function apiBrowseViewUrl(filePath: string): string {
  return `${BASE}/browse/view?path=${encodeURIComponent(filePath)}`
}

export async function apiFetchFileText(filePath: string): Promise<string> {
  const res = await fetch(apiBrowseViewUrl(filePath), { headers: authHeaders() })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'Unknown error' }))
    throw new Error(err.detail || 'Failed to load file')
  }
  return res.text()
}

export interface FileChunk {
  lines: string[]
  byte_offset: number
  next_offset: number
  total_size: number
  eof: boolean
  has_more_before: boolean
}

export async function apiBrowseChunk(
  filePath: string,
  opts?: { offset?: number; n?: number },
): Promise<FileChunk> {
  const params = new URLSearchParams({ path: filePath })
  if (opts?.offset !== undefined) params.set('offset', String(opts.offset))
  if (opts?.n !== undefined) params.set('n', String(opts.n))
  const res = await fetch(`${BASE}/browse/chunk?${params}`, { headers: authHeaders() })
  return handleResponse(res)
}

export interface SearchResult {
  path: string
  name: string
  name_match: boolean
  matches: { line_num: number; line: string }[]
}

export async function apiBrowseSearch(
  path: string,
  query: string,
): Promise<{ results: SearchResult[]; query: string; truncated: boolean }> {
  const params = new URLSearchParams({ path, query })
  const res = await fetch(`${BASE}/browse/search?${params}`, { headers: authHeaders() })
  return handleResponse(res)
}

export interface GrepMatch {
  line_num: number
  line: string
  context_before: string[]
  context_after: string[]
}

export interface GrepResult {
  matches: GrepMatch[]
  truncated: boolean
  truncate_reason: string
  bytes_scanned: number
  lines_scanned: number
  file_size: number
  pattern: string
}

export async function apiBrowseGrep(
  path: string,
  pattern: string,
  opts?: { is_regex?: boolean; max_results?: number; context_lines?: number; max_scan_mb?: number },
): Promise<GrepResult> {
  const res = await fetch(`${BASE}/browse/grep`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ path, pattern, ...opts }),
  })
  return handleResponse(res)
}

export interface FileStat {
  path: string
  name: string
  suffix: string
  size: number
  modified_at: string
  line_count: number | null
}

export async function apiBrowseStat(path: string): Promise<FileStat> {
  const res = await fetch(`${BASE}/browse/stat?path=${encodeURIComponent(path)}`, { headers: authHeaders() })
  return handleResponse(res)
}

export interface DiffHunk {
  type: 'same' | 'add' | 'remove'
  line: string
  lineA?: number
  lineB?: number
}

export async function apiBrowseDiff(
  pathA: string,
  pathB: string,
  maxLines = 10000,
): Promise<{
  hunks: DiffHunk[]
  truncated_a: boolean
  truncated_b: boolean
  size_a: number
  size_b: number
  lines_a: number
  lines_b: number
}> {
  const res = await fetch(`${BASE}/browse/diff`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ path_a: pathA, path_b: pathB, max_lines: maxLines }),
  })
  return handleResponse(res)
}

// ─── Liberty viewer ───────────────────────────────────────────────────────────

export interface LibCellEntry {
  name: string
  line_num: number
  byte_offset: number
}

export interface LibCellPage {
  cells: LibCellEntry[]
  total: number
  indexed: boolean
  indexing: boolean
  offset: number
  limit: number
}

export interface LibTable {
  index_1: number[]
  index_2: number[]
  /**
   * 2D matrix. For 2D NLDM tables this is the only data.
   * For 3D LVF / OCV sigma tables this is the first slice (typically the
   * "early" half) — use `slices` to access every slice.
   * For CCS vectors this is reshaped as N×1 so heat-grid renderers still work.
   */
  values: number[][]
  /** 3D LVF / OCV sigma — one 2D matrix per index_3 entry. */
  index_3?: number[]
  slices?: number[][][]
  /** CCS vector hint — when set the table is a 1-D waveform over time. */
  kind?: 'vector'
  values_1d?: number[]
  time?: number[]
  operating_point?: {
    slew: number | null
    cap: number | null
    reference_time: number | null
  }
}

export interface LibAttrEntry {
  name: string
  value: string
}

export interface LibGroup {
  group_name: string
  args: string[]
  /** Last-write-wins map for backward compat. Use attrs_list for the full set. */
  attrs: Record<string, string>
  /** Source-order list of every attribute, including duplicates. */
  attrs_list?: LibAttrEntry[]
  groups: Record<string, LibGroup[]>
  table?: LibTable
}

export interface LibCellDetail extends LibGroup {
  name: string
  raw: string
}

export async function apiLibCells(
  path: string,
  opts?: { search?: string; offset?: number; limit?: number },
): Promise<LibCellPage> {
  const params = new URLSearchParams({ path })
  if (opts?.search) params.set('search', opts.search)
  if (opts?.offset !== undefined) params.set('offset', String(opts.offset))
  if (opts?.limit !== undefined) params.set('limit', String(opts.limit))
  const res = await fetch(`${BASE}/lib/cells?${params}`, { headers: authHeaders() })
  return handleResponse(res)
}

export async function apiLibIndexStatus(
  path: string,
): Promise<{ indexed: boolean; indexing: boolean; total: number | null }> {
  const res = await fetch(`${BASE}/lib/index-status?path=${encodeURIComponent(path)}`, { headers: authHeaders() })
  return handleResponse(res)
}

export async function apiLibCell(path: string, name: string): Promise<LibCellDetail> {
  const res = await fetch(`${BASE}/lib/cell?path=${encodeURIComponent(path)}&name=${encodeURIComponent(name)}`, { headers: authHeaders() })
  return handleResponse(res)
}
