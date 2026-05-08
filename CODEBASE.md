# Codebase Guide — Quest Kit Explorer

A map of every file, how it connects, and where to go when you need to change something.

---

## Top-level layout

```
kit_explorer/
├── backend/               FastAPI Python API
│   ├── main.py            Single file — all routes, models, DB, AI logic
│   ├── requirements.txt   Python dependencies
│   ├── wheels/            Pre-downloaded wheels for offline install
│   ├── kit_explorer.db    SQLite database (auto-created on first run)
│   └── .env               Environment variables (secrets, host overrides)
├── frontend/              Next.js 14 app
│   ├── app/               App Router pages and layouts
│   ├── components/        Shared React components
│   ├── lib/               State, API calls, custom hooks
│   ├── node_modules/      Pre-installed — no npm install needed
│   ├── .next/             Build cache — no next build needed
│   ├── next.config.js     Proxy: /api/* → backend port 8000
│   └── .env.local         NEXT_PUBLIC_BACKEND_URL
├── sample_data/           Example run_controller.json
├── start.sh               Unified launcher (offline-capable)
└── README.md              Quick-start + user guide
```

---

## Backend: `backend/main.py`

One file, ~1 370 lines. Sections are clearly separated by `# ----------` banners.

### Startup (lines 1–90)

| Block | What it does |
|-------|-------------|
| imports | stdlib + fastapi + pydantic + jwt + httpx + anthropic |
| env vars | `OLLAMA_HOST`, `OLLAMA_MODEL`, `SYSTEM_HOST`, `RUN_TOKEN_CMD`, `ANTHROPIC_API_KEY` |
| `init_db()` | Creates SQLite tables on first run; runs `ALTER TABLE` migrations safely |

**Database schema** (auto-created by `init_db`):

```
users        id, first_name, last_name, knox_id, password_hash, created_at, run_token
projects     id, user_id, name, data (JSON blob), created_at, updated_at
runs         id, project_id, user_id, run_job_path, kits_flows (JSON), status_data (JSON),
             created_at, updated_at
```

### Pydantic models (lines 95–190)

Request/response schemas. Named `*Request` for inputs. Key ones:

| Model | Used by |
|-------|---------|
| `RegisterRequest` / `LoginRequest` | Auth endpoints |
| `SearchRequest` | `POST /api/kits/search` |
| `SaveProjectRequest` | Project CRUD |
| `RunCreateRequest` | Old-style run create (from LSF page) |
| `SubmitRunRequest` | New full-payload submit (from Run page) |
| `KitChatRequest` / `KitChatContext` | AI chat endpoint |
| `RunTokenRequest` | Save/update run token |

### Auth (lines 190–260)

- `hash_password()` — SHA-256 (no salt; acceptable for internal tool)
- `create_token()` — HS256 JWT, 7-day expiry
- `get_current_user()` — FastAPI dependency, validates Bearer token, returns `{id, first_name, last_name, knox_id}`

### Kit scanning (lines 268–390)

`parse_kit_type(name)` — Infers kit type (FLK, PMK, CDM, etc.) from the kit folder name by scanning each `_`-delimited part against a known set. Falls back to the last non-numeric part.

`POST /api/kits/search` — Accepts a filesystem `path`. Scans subdirectories as kits; scans each kit's subdirectories as views. Returns:
```json
{
  "views": ["view1", "view2"],
  "qa_flows": ["CROSSFIRE", ...],
  "kit_groups": { "FLK": { "kits": [...], "kit_count": N, "view_count": N } }
}
```

### Project CRUD (lines 419–545)

Standard REST. Project `data` is an opaque JSON blob — the frontend serialises the entire app state into it. On load, the blob is dispatched as `LOAD_STATE` which restores everything.

| Endpoint | Action |
|----------|--------|
| `GET /api/projects` | List user's projects |
| `POST /api/projects` | Create |
| `GET /api/projects/{id}` | Fetch one |
| `PUT /api/projects/{id}` | Update (auto-save) |
| `POST /api/projects/{id}/copy` | Duplicate |
| `DELETE /api/projects/{id}` | Delete |

### Runs — filesystem-based (lines 549–700)

`scan_kit_flow_status(path, kit, flow)` — Looks for marker files under `path/kit/flow/`. Returns `"done"`, `"running"`, `"failed"`, or `"pending"` based on file presence.

| Endpoint | Action |
|----------|--------|
| `POST /api/projects/{id}/runs` | Create run record |
| `GET /api/projects/{id}/runs` | List runs |
| `GET /api/runs/{id}` | Get one run + status |
| `POST /api/runs/{id}/refresh` | Re-scan filesystem for status |
| `PATCH /api/runs/{id}/status` | Manually set one kit/flow status |
| `DELETE /api/runs/{id}` | Delete run record |

### Run submission (lines 1286–1369)

`POST /api/run/submit` — Accepts the full selection payload from the Run page.
Converts `selected_kits[].selected_flows` into the internal `kits_flows` dict,
inserts a run record with all statuses set to `"submitted"`,
then fires `_simulate_run(run_id)` as a FastAPI background task.

`_simulate_run(run_id)` — Placeholder: waits 3 s → sets all to `"running"`, waits 6 s → sets all to `"done"`. Replace this with real job submission logic.

### Run token + alive check (lines 1231–1284)

User-specific token stored in `users.run_token`.

| Endpoint | Action |
|----------|--------|
| `GET /api/user/run-token` | Return stored token + `command` + `system_host` |
| `POST /api/user/run-token` | Save token |
| `DELETE /api/user/run-token` | Clear token |
| `GET /api/run/alive` | Ping `SYSTEM_HOST/alive` with token (demo: always returns OK) |

To make alive check real: replace the `return {"ok": True, ...}` line in `check_system_alive` with the actual `httpx` call (already written above it, commented out).

### AI assistant — run chat (lines 703–830)

Used by the Monitor page. Given a `run_id`, streams a Claude/Ollama response that has access to the run's kit/flow status. Uses Anthropic API if `ANTHROPIC_API_KEY` is set, else Ollama.

### AI assistant — kit chat (lines 848–1230)

Used by the global AI Assistant panel (all pages).

`_ollama_status()` — Hits `OLLAMA_HOST/api/tags`, returns all available model names.

`_build_ollama_system_prompt()` — Minimal 4-line system prompt for small Ollama models.

`_inject_state_into_messages(messages, ctx)` — Prepends a `<state>` XML block to the last user message. This is how the LLM "sees" the current selection without relying on long system prompts that small models ignore.

`_intent(msg)` — Whole-word regex scan for select/deselect intent. Returns `"select"`, `"deselect"`, or `""`. Used by `_rule_extract`.

`_rule_extract(user_msg, ctx)` — Rule-based NLP that fires *before* the LLM. If the user says "deselect all FLK kits", this produces the action map directly without an LLM round-trip. Returns `{}` if no rules match (LLM then takes over).

`POST /api/kits/chat` — Ollama-only streaming chat endpoint. SSE stream of `{"text": "..."}` chunks ending with `[DONE]`.

`POST /api/kits/extract-actions` — After a chat turn, determines what kit actions (select/deselect) the assistant suggested. Called client-side after streaming completes.

---

## Frontend: file map

### `app/` — Pages (Next.js App Router)

```
app/
├── layout.tsx              Root layout: wraps everything in AppProvider
├── page.tsx                Redirect → /login
├── globals.css             Global Tailwind base styles
├── login/page.tsx          Login form
├── register/page.tsx       Register form
└── explorer/
    ├── layout.tsx          Explorer shell: sidebar + SelectedKitsPanel + AIAssistPanel
    │                       Also renders the page nav footer (Prev/Next buttons)
    ├── projects/page.tsx   Project list — create, open, copy, delete
    ├── kit/page.tsx        Kit discovery, view/flow selection, per-kit overrides
    ├── project/page.tsx    Project metadata form (tech, customer, DK version, etc.)
    ├── lsf/page.tsx        LSF queue + per-flow job limits + JSON download
    ├── run/page.tsx        Token setup → system check → submit → status polling
    └── monitor/page.tsx    Run history, per-kit/flow status table, refresh
```

### `components/` — Shared UI

| File | What it renders |
|------|----------------|
| `SelectedKitsPanel.tsx` | Right sidebar — tree of selected kits grouped by type; inline deselect; per-kit flow tags; global flows/views summary at top |
| `AIAssistPanel.tsx` | Right sidebar — Ollama model picker, chat history, KitFlowForm for attaching context, streaming chat with action application |

### `lib/` — Logic

| File | Responsibility |
|------|---------------|
| `store.tsx` | Global state via React Context + `useReducer`. All types (`AppState`, `SelectedKit`, `KitGroup`, etc.). `buildOutputFlows()` helper. Persists to `localStorage` on every dispatch. |
| `api.ts` | All `fetch()` calls to the backend. Named `api*` functions. Auth token is read from `localStorage` on every call. Streaming endpoints use an async generator over SSE. |
| `useSaveProject.ts` | Hook: debounces project auto-save. Call `save()` anywhere; it serialises full state and calls `apiUpdateProject`. |

---

## State shape (`AppState`)

```typescript
{
  user: { first_name, last_name, knox_id } | null
  token: string | null                    // JWT; null = logged out
  projectId: number | null
  projectName: string
  releasePath: string                     // scanned kit directory
  availableViews: string[]
  availableQaFlows: string[]
  kitGroups: Record<type, KitGroup>       // raw scan result
  selectedViews: string[]
  selectedQaFlows: string[]               // global flow selection
  flowPaths: Record<flow, FlowPathConfig> // path overrides for CROSSFIRE, RUNCV, etc.
  selectedKits: SelectedKit[]             // [{name, type, raw_flows, selected_flows}]
  projectDetails: ProjectDetails          // tech, customer, release_date, ...
  pvtListChecker: PvtListChecker
  lsfConfig: { queues: string[]; parallel_job_limits: Record<flow, number> }
}
```

`LOAD_STATE` action replaces the entire state (used when opening a saved project).

---

## Data flow: Kit page → backend → state

```
User types path → handleSearch() → apiSearchKits(path)
  → POST /api/kits/search
  → backend scans directory, groups kits by type
  → returns { views, qa_flows, kit_groups }
  → dispatch SET_RELEASE_DATA
  → state.kitGroups populated, selectedViews set to all views
```

## Data flow: AI chat

```
User types message → AIAssistPanel sends POST /api/kits/chat (SSE)
  → backend: _rule_extract() → if rules match, return actions immediately
  → backend: _inject_state_into_messages() → prepend <state> block
  → backend: stream Ollama response token by token
  → frontend renders chunks as they arrive
  → on [DONE]: POST /api/kits/extract-actions
  → backend: _rule_extract() on (user_msg + assistant_msg)
  → returns { select: [kitNames], deselect: [kitNames] }
  → frontend dispatches TOGGLE_KIT for each
```

## Data flow: Run submit

```
User clicks Submit → apiSubmitRun(full_payload)
  → POST /api/run/submit
  → backend builds kits_flows = {kit.name: kit.selected_flows}
  → inserts run record (all statuses = "submitted")
  → kicks off _simulate_run() as background task
  → returns { run_id, kit_count, flow_count }
  → frontend starts polling GET /api/runs/{run_id} every 2 s
  → shows submitted → running → done
```

---

## How to add a new page

1. Create `frontend/app/explorer/<name>/page.tsx` (use `'use client'` if it needs state).
2. Add an entry to `PAGE_ORDER` and `navItems` in `frontend/app/explorer/layout.tsx`.
3. Read state via `const { state, dispatch } = useApp()`.
4. Add any new backend endpoints to `backend/main.py` (follow the existing pattern).
5. Add API helper to `frontend/lib/api.ts`.

## How to add a new state field

1. Add the field to `AppState` in `lib/store.tsx`.
2. Set the initial value in `initialState`.
3. Add an action type to the `Action` union.
4. Handle it in the `reducer` switch.
5. Add a `SET_*` dispatch call wherever it's mutated.
6. It will be auto-persisted to `localStorage` and auto-saved to the project blob.

## How to change the kit discovery logic

Edit `search_kits()` in `backend/main.py` (line ~316).
Currently: `path` → subdirs are kit names → each kit's subdirs are views.
The `parse_kit_type()` function (line ~268) controls grouping.

## How to replace the placeholder run executor

Replace `_simulate_run()` (line ~1301) with real job submission code.
The function receives `run_id`; call `_set_run_overall_status(run_id, status)` to update
per-kit/flow statuses as the real job progresses.

## How to enable real alive-check

In `check_system_alive()` (line ~1268), replace the demo `return` with:
```python
async with httpx.AsyncClient(timeout=10) as client:
    r = await client.get(f"{SYSTEM_HOST}/alive",
                         headers={"Authorization": f"Bearer {run_token}"})
    return {"ok": r.status_code == 200, "status_code": r.status_code, ...}
```

---

## Key constants

| Location | Name | Default |
|----------|------|---------|
| `backend/main.py` | `OLLAMA_HOST` | `http://localhost:11434` |
| `backend/main.py` | `OLLAMA_MODEL` | `llama3.2` |
| `backend/main.py` | `SYSTEM_HOST` | `http://localhost:9000` |
| `backend/main.py` | `RUN_TOKEN_CMD` | `quest token` |
| `backend/main.py` | `QA_FLOWS` | `CROSSFIRE, DATASHEETCHECKER, NDM_GENERATION, PARTIAL_QA, RUNCV, VALKIT, VVK` |
| `backend/main.py` | `PATH_FLOWS` | `CROSSFIRE, RUNCV, VALKIT` |
| `backend/main.py` | `DUAL_PATH_FLOWS` | `PARTIAL_QA` |
| `frontend/lib/store.tsx` | `PATH_FLOWS` | same set, used in `buildOutputFlows` |
| `frontend/app/explorer/layout.tsx` | `PAGE_ORDER` | navigation sequence array |

---

## Styling conventions

- All UI uses **Tailwind CSS utility classes** — no separate CSS files.
- Dark sidebar/panels: `bg-[#0F172A]` (slate-900).
- Light main content area: `bg-[#F1F5F9]` (slate-100).
- Accent: `blue-600` for primary actions, `violet-600` for AI, `emerald` for success, `red` for danger, `amber` for warnings.
- Text hierarchy: `text-white` (headings) → `text-slate-300` (body) → `text-slate-500` (muted) → `text-slate-700` (dimmed).
