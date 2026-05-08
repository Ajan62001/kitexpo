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
