# AI Assistant Mode — Design Doc

Single agent, four surfaces, Ollama-only. Designed to operate across the whole
Kit Explorer flow (projects → kit → project → lsf → run → monitor).

Status: **design — not yet implemented.** Sign off on this doc before code changes.

---

## 1. Goals & non-goals

**Goals**
- One AI agent that can drive any user-reachable action across all pages.
- Four UX surfaces backed by one kernel: chat panel, Cmd+K palette, inline
  banners, run-doctor.
- Proactive (banners, suggestions on state change) and reactive (chat, palette).
- Reliable on small Ollama models — meaning *rules first, LLM second*.
- Auto-execute safe mutations; confirm risky ones; hard-confirm destructive.
- Page navigation allowed, with a visible breadcrumb so the user knows why.

**Non-goals (v1)**
- Anthropic / cloud LLM. Ollama only.
- Voice input.
- Multi-user collaboration (shared agent state).
- Anything that writes to the filesystem outside of read-only scans.

**Model availability (Ollama, local)**
- **Fast tier** (default): `qwen2.5-coder:7b` or `llama3.1:8b`. Sub-second to
  few-second responses. Used for the overwhelming majority of turns.
- **Heavy tier** (escalation): `gpt-oss:20b` or larger. Better at multi-step
  planning, diagnostic synthesis, ambiguous intents. **Slow** — tens of seconds
  per response. Avoid unless the turn genuinely needs it.

The kernel routes between tiers automatically per §4.5; users can also
force-escalate from the UI.

---

## 2. Architecture overview

```
┌─────────────────────────────────────────────────────────────┐
│                        FRONTEND                              │
│                                                              │
│  ┌──────────┐  ┌────────┐  ┌─────────┐  ┌───────────────┐    │
│  │ AI Panel │  │ Cmd+K  │  │ Banners │  │ Run-doctor    │    │
│  └────┬─────┘  └───┬────┘  └────┬────┘  └──────┬────────┘    │
│       │            │            │              │             │
│       └────────────┴────────────┴──────────────┘             │
│                          │                                   │
│                  ┌───────▼────────┐                          │
│                  │  agent client  │  lib/agent.ts            │
│                  │  - SSE stream  │                          │
│                  │  - dispatcher  │                          │
│                  │  - confirm UX  │                          │
│                  └───────┬────────┘                          │
└──────────────────────────┼───────────────────────────────────┘
                           │ POST /api/agent/turn (SSE)
                           │ POST /api/agent/suggest
┌──────────────────────────▼───────────────────────────────────┐
│                        BACKEND                                │
│                                                               │
│   ┌─────────────────── agent kernel ───────────────────────┐  │
│   │                                                        │  │
│   │   1. context assembly (state + page + memory)          │  │
│   │   2. rule extractor   (deterministic, broad)           │  │
│   │   3. model router     (fast vs. heavy tier)            │  │
│   │   4. residual planner (Ollama, structured output)      │  │
│   │   5. action validator (schema + safety tags)           │  │
│   │   6. SSE response     (text stream + action list)      │  │
│   │                                                        │  │
│   └────────────────────────────────────────────────────────┘  │
│                                                               │
│   memory:  user_agent_memory table (sqlite)                   │
│   models:  fast  → qwen2.5-coder:7b  (default)                │
│           heavy → gpt-oss:20b        (escalation only)        │
└───────────────────────────────────────────────────────────────┘
```

---

## 3. Action grammar

The kernel emits **actions**, each with a stable schema. Frontend dispatches
state actions directly; API actions go through `lib/api.ts` first.

### 3.1 Schema

```typescript
type AgentAction = {
  id: string                          // uuid for this action instance
  type: ActionType                    // see catalog below
  args: Record<string, any>           // type-specific
  side_effect: 'state' | 'api' | 'navigation' | 'readonly'
  trust: 'auto' | 'confirm' | 'hard_confirm'
  description: string                 // shown to user in plan card / toast
  rationale?: string                  // optional one-line "why"
}
```

`trust` is set by the kernel from a static table (see §6). Frontend re-validates
before executing — never trusts the LLM.

### 3.2 Catalog

| type | args | side_effect | trust | dispatches / calls |
|------|------|-------------|-------|---------------------|
| **Navigation** |  |  |  |  |
| `goto_page` | `{ page }` | navigation | auto | `router.push('/explorer/' + page)` |
| **Project** |  |  |  |  |
| `open_project` | `{ id }` | api | confirm | `apiGetProject` + `LOAD_STATE` |
| `create_project` | `{ name }` | api | confirm | `apiCreateProject` |
| `set_project_detail` | `{ field, value }` | state | auto | `SET_PROJECT` |
| `set_pvt_field` | `{ field, value }` | state | auto | `SET_PVT` |
| `delete_project` | `{ id }` | api | hard_confirm | `apiDeleteProject` |
| **Kit** |  |  |  |  |
| `scan_path` | `{ path }` | api | confirm | `apiSearchKits` + `SET_RELEASE_DATA` |
| `select_kit` | `{ name }` | state | auto | `TOGGLE_KIT` (only when not selected) |
| `deselect_kit` | `{ name }` | state | auto | `TOGGLE_KIT` (only when selected) |
| `set_group_kits` | `{ type, select }` | state | auto | `SET_KITS_FOR_GROUP` |
| `clear_kits` | `{}` | state | confirm | `CLEAR_KITS` |
| `set_views` | `{ views }` | state | auto | `SET_ALL_VIEWS` |
| `set_qa_flows` | `{ flows }` | state | auto | `SET_ALL_QA_FLOWS` |
| `set_kit_flows` | `{ kitName, flows }` | state | auto | `SET_KIT_FLOWS` |
| `set_flow_path` | `{ flow, config }` | state | auto | `SET_FLOW_PATH` |
| **LSF** |  |  |  |  |
| `set_lsf_queues` | `{ queues }` | state | auto | `SET_LSF` |
| `set_parallel_limit` | `{ flow, limit }` | state | auto | `SET_LSF_LIMIT` |
| **Run** |  |  |  |  |
| `submit_run` | `{}` | api | hard_confirm | `apiSubmitRun` |
| `refresh_run` | `{ id }` | api | auto | `apiRefreshRun` |
| `set_run_status` | `{ id, kit, flow, status }` | api | confirm | `apiPatchRunStatus` |
| `delete_run` | `{ id }` | api | hard_confirm | `apiDeleteRun` |
| `resubmit_failed` | `{ id, filter? }` | api | hard_confirm | composite (read failed → submit) |
| **Diagnostic** |  |  |  |  |
| `read_markers` | `{ id, kit, flow }` | readonly | auto | `apiReadMarkers` (new) |
| `summarize_failures` | `{ id }` | readonly | auto | `apiSummarizeFailures` (new) |
| `explain_state` | `{ topic? }` | readonly | auto | kernel-only, returns text |
| **Auth** |  |  |  |  |
| `logout` | `{}` | state | confirm | `LOGOUT` |

### 3.3 Composite actions

`resubmit_failed` is composite: backend reads failed kit/flow pairs from the run
record, builds a fresh submit payload, calls submit. From the user's POV it's
one action with one confirm. Internally it's a sequence — each leg can fail
independently and is reported to the user.

---

## 4. Context assembly

What the kernel sends to the LLM on every turn.

### 4.1 Inputs

```python
{
  "user_message": str,
  "page": "projects" | "kit" | "project" | "lsf" | "run" | "monitor",
  "state_snapshot": AppState,        # full client state, sent on every request
  "run_id": int | None,              # only on monitor/run pages
  "agent_memory": {                  # personal, see §9
    "frequent_paths": [str],
    "frequent_queues": [str],
    "default_views": [str],
    "default_flows": [str],
  },
  "history": [{role, content}]       # last N=8 turns of THIS session
}
```

### 4.2 LLM-visible prompt format

System prompt (small, structure-focused):

```
You are an assistant inside a kit-management web app. The user's current state
is in <state>. You can propose actions from the catalog in <actions>.

Reply in two parts, separated by ---:
1. A 1-2 sentence natural reply.
2. A JSON array of actions to take, schema: {type, args, description, rationale}.

If no action is needed, return an empty array [].
Never invent action types. Never guess kit names not in <state>.
```

State is injected as a **compact JSON** (not the raw `AppState` — strip empty
fields, truncate `kitGroups` to type/count summary unless the message names a
kit). Keeps token count manageable on Ollama.

### 4.3 Why structured output and not tool-calling

Ollama's tool-calling support is uneven across models. A `text --- json` split
parses cleanly with a regex, works on every Ollama model, and degrades
gracefully (if the JSON is malformed we just show the text reply with no
actions instead of crashing).

### 4.4 Why one prompt format for both tiers

Identical system prompt for fast and heavy. Differences are in **context size**
(heavy gets fuller state + longer history) and **expected output complexity**
(heavy is asked for plans up to N actions; fast is capped at 1–2). One format
means we can cheaply re-run a turn on the heavy model if the fast result looks
malformed or low-quality (§4.5).

### 4.5 Model routing

Routing decision happens **after** the rule extractor and **before** the LLM
call. Cheap rules first, expensive model last.

```
              ┌────────────────────────┐
user message →│   rule extractor       │── high-conf actions ─→ done, no LLM
              └──────────┬─────────────┘
                         │ residual
                         ▼
              ┌────────────────────────┐
              │   model router         │
              │   (heuristics + flags) │
              └──┬──────────────────┬──┘
                 │                  │
                 ▼                  ▼
            FAST tier          HEAVY tier
       (qwen2.5-coder:7b)    (gpt-oss:20b)
                 │                  │
                 └────────┬─────────┘
                          ▼
                   action validator
```

**Default to fast.** Escalate to heavy only when at least one of the following
is true:

| Signal | Why it warrants heavy |
|--------|----------------------|
| `expected_actions > 3` (rule extractor partial-matched a multi-step plan) | small models drop or repeat actions in long lists |
| Diagnostic intent (`why`, `explain`, `summarize`, `compare`) **AND** large diagnostic context (≥3 marker files, or ≥5 failed kit/flow pairs) | synthesis quality matters more than latency |
| Run-doctor `summarize_failures` action | always heavy — accuracy critical, called rarely |
| Ambiguous intent: rule extractor returned 0 high-conf, message length > 30 words, references multiple state regions (kit + lsf + run) | small model tends to hallucinate cross-region actions |
| User-forced escalation (UI toggle, explicit phrase like *"think harder"* or *"use big model"*) | obvious |

**Otherwise: fast.** Most turns hit the fast path or skip the LLM entirely
thanks to rule extraction.

**Fast-then-heavy fallback** (optional, off by default): if fast produces
malformed JSON OR validator rejects all actions, kernel can re-run the turn on
heavy. Adds latency but catches the long tail. Configurable per environment.

**UX during heavy calls** — kernel emits an early SSE event
`{"meta": {"tier": "heavy", "expected_seconds": 20}}` so the surface can show
*"Using larger model — this may take ~20s"* instead of a silent spinner. Cmd+K
palette never invokes heavy (latency would defeat the purpose); it falls back
to fast or returns "ask in the chat panel for a deeper plan."

### 4.6 Where routing logic lives

`backend/agent/router.py` — pure function `pick_tier(message, rule_result, ctx) → "fast" | "heavy"`.
Easy to unit-test, easy to tweak heuristics over time. No LLM involvement in
the routing decision itself.

---

## 5. Rule extractor (the heavy lifter)

Runs **before** the LLM. If rules produce ≥1 actions with high confidence,
**skip the LLM entirely** and stream a templated reply ("Selecting all FLK
kits…"). This is what keeps the UX fast and reliable.

### 5.1 Categories

| Category | Triggers | Action |
|----------|----------|--------|
| **Selection verbs** | `select all FLK`, `deselect all`, `select kit X` | `set_group_kits`, `select_kit`, `clear_kits` |
| **Flow verbs** | `enable CROSSFIRE`, `turn off RUNCV`, `add VALKIT` | `set_qa_flows` (delta) |
| **View verbs** | `select all views`, `only view1` | `set_views` |
| **Path setters** | `set CROSSFIRE path to /x/y` | `set_flow_path` |
| **Project field setters** | `tech is N3`, `set customer to ACME` | `set_project_detail` |
| **LSF** | `add queue lsf_long`, `parallel limit for VVK = 4` | `set_lsf_queues`, `set_parallel_limit` |
| **Navigation** | `go to lsf page`, `open monitor` | `goto_page` |
| **Run ops** | `submit`, `refresh`, `resubmit failed` | `submit_run`, `refresh_run`, `resubmit_failed` |
| **Diagnostic** | `why did X fail`, `show failures` | `summarize_failures` + `explain_state` |

### 5.2 Confidence

Each rule returns `{action, confidence}` in [0,1]. ≥0.8 → skip LLM. 0.5–0.8 →
LLM is asked to confirm. <0.5 → LLM takes over fully. Reduces LLM dependency
for the common cases (which is most of them).

### 5.3 Where rules live

`backend/main.py` already has `_intent` and `_rule_extract`. Refactor into
`backend/agent/rules.py` with one function per category, returning
`list[AgentAction]`.

---

## 6. Trust model

Static table in `backend/agent/trust.py`. Action `type` → `trust` tier.
Frontend re-validates against an identical TS copy in `lib/agent/trust.ts`.

| trust tier | UX |
|------------|----|
| `auto` | Execute on receipt. Show toast: *"Agent: selected 12 FLK kits — undo"*. Toast lives 5s; Undo reverses by dispatching the inverse action. |
| `confirm` | Plan card appears. User clicks Run. Single click. |
| `hard_confirm` | Plan card with typed confirmation: user types `submit` / `delete` to enable Run. |

### 6.1 Plan card

```
┌─────────────────────────────────────────────────────┐
│  Agent plan (3 actions)              [✏ Edit]       │
├─────────────────────────────────────────────────────┤
│  ☑ Scan /proj/abc/release/v2                        │
│  ☑ Select all FLK kits                              │
│  ☑ Enable CROSSFIRE, RUNCV                          │
├─────────────────────────────────────────────────────┤
│         [ Cancel ]   [ Run all (3) ]                │
└─────────────────────────────────────────────────────┘
```

Multi-action plans always use a plan card even when each individual action is
`auto` — batch execution should be opt-in.

### 6.2 Navigation breadcrumb

When `goto_page` fires, top of viewport gets:

```
[← back]  Agent navigated here to submit your run.   [×]
```

Auto-dismisses after 8s or on next user nav.

---

## 7. Surfaces

### 7.1 Global AI Panel (existing → upgraded)

`components/AIAssistPanel.tsx` is rewired to the new kernel. Visible on every
explorer page (it already is). Differences from today:

- Sees full `AppState`, not just kit slice.
- Action catalog is the full grammar, not just select/deselect.
- After streaming text, applies actions through the new dispatcher (with
  confirm where needed).
- **Tier indicator + override**: header shows current tier (fast/heavy) when a
  request is inflight; small "🧠 think harder" toggle next to the input forces
  heavy on the next turn (resets after).

### 7.2 Cmd+K palette

New component `components/AgentPalette.tsx`. Mounted at root in
`app/explorer/layout.tsx`. Triggered by `Cmd+K` / `Ctrl+K`.

UX:
- Single input field, no chat history.
- On debounced input (250ms): calls `/api/agent/turn` with `mode=palette`.
- Shows top 3 actions ranked by confidence.
- Enter → execute first. ↓+Enter → execute second. Etc.
- Esc closes.

Keyboard-only operation. No mouse needed.

**Model policy**: palette is **fast-tier only**, never escalates. If a query
needs the heavy model, palette returns *"Open the AI panel for a fuller
answer"* with a one-click handoff that pre-fills the panel with the same
query and forces heavy.

### 7.3 Inline banners

`components/AgentCoach.tsx` — small dismissable banner at top of each page.

**Triggered by deterministic rules**, not the LLM. List of triggers:

| Page | Condition | Banner text | Action button |
|------|-----------|-------------|---------------|
| kit | `selectedKits.length > 0 && selectedQaFlows.length === 0` | "No QA flows selected." | "Enable defaults" → `set_qa_flows(default_flows from memory)` |
| kit | `selectedKits.length > 0 && selectedViews.length === 0` | "No views selected." | "Select all views" → `set_views(availableViews)` |
| kit | path-flow selected, path empty | "CROSSFIRE has no path set." | "Set path…" → focus input |
| project | `selectedKits.length > 0 && !projectDetails.tech` | "Tech not set." | "Fill required fields" → focus form |
| lsf | `selectedQaFlows` ⊄ `parallel_job_limits keys` | "Some flows have no parallel limit." | "Use defaults" |
| run | run_token missing | "No run token saved." | "Open token setup" → focus token input |
| monitor | run has failed kits | "3 kits failed in last run." | "Show summary" → `summarize_failures` |

LLM is **only** called when user clicks the action button — to fill in the
specifics (e.g. *"which views?"* — uses memory or `availableViews`). Banner
appearance never depends on LLM.

### 7.4 Run-doctor

A panel on `/explorer/monitor` that opens when a run is selected. Internally
just a scoped agent session: `run_id` is pinned in context, action grammar is
filtered to run-related actions only.

Default initial message (auto-fired on panel open if run has failures):
*"This run has 3 failed kits. Want me to summarise why?"*

User clicks → kernel runs `read_markers` for each failed kit/flow, then asks
LLM to summarise. Summary is **diagnostic only** — no automatic resubmit.

**Model policy**: failure summarisation always uses **heavy tier**. Quality
matters and these are infrequent calls (one per run inspection). UI shows
*"Analysing failures with larger model — this may take ~30s"* with a
cancellable spinner.

---

## 8. API surface

### 8.1 New endpoints

```
POST /api/agent/turn          (SSE)
  body: { user_message, page, run_id?, history }
  resp: stream of {text:"..."} chunks, then {actions:[...]}, then [DONE]
  - state_snapshot is read from the JWT-resolved active project; client
    sends a hash for cache invalidation.

POST /api/agent/suggest       (no streaming)
  body: { page, state_hash }
  resp: { suggestions: [AgentAction] }
  - Used by banner action buttons to materialise specifics.

GET  /api/agent/memory
POST /api/agent/memory        (upsert keys)
  - Personal memory. See §9.

GET  /api/runs/{id}/markers?kit=X&flow=Y       (new, readonly)
GET  /api/runs/{id}/failure-summary             (new, calls LLM)
```

### 8.2 Modified

- `POST /api/kits/chat` — deprecated, redirected to `/api/agent/turn` with a
  page=kit hint for one release, then removed.
- `POST /api/kits/extract-actions` — removed; actions now come back inside the
  same `/api/agent/turn` response.

### 8.3 Frontend `lib/api.ts` additions

```
apiAgentTurn(body): AsyncGenerator<AgentChunk>
apiAgentSuggest(body)
apiGetAgentMemory()
apiSetAgentMemory(patch)
apiReadMarkers(runId, kit, flow)
apiSummarizeFailures(runId)
```

---

## 9. Memory

### 9.1 Storage

```sql
CREATE TABLE user_agent_memory (
  user_id INTEGER PRIMARY KEY,
  data JSON NOT NULL,            -- { frequent_paths, frequent_queues, default_views, default_flows, ... }
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
```

### 9.2 What's written

Updated on relevant state changes (debounced server-side):

- `frequent_paths` — last 5 distinct `releasePath` values
- `frequent_queues` — last 5 distinct `lsfConfig.queues` entries
- `default_views` — most-used views in last 10 projects
- `default_flows` — most-used qa flows in last 10 projects
- `last_project_id`

### 9.3 What's read

Loaded into context on every `/api/agent/turn`. Used by banner action buttons
("enable defaults" pulls from `default_flows`).

---

## 10. File changes (per build step)

### Step 1 — kernel + grammar (foundation, no UX change)

**New**:
- `backend/agent/__init__.py`
- `backend/agent/grammar.py` — action types, schemas, validators
- `backend/agent/trust.py` — trust tier table
- `backend/agent/rules.py` — rule extractor (lifts from `_rule_extract`)
- `backend/agent/context.py` — context assembly + state compaction
- `backend/agent/router.py` — fast/heavy tier picker (pure function, unit-tested)
- `backend/agent/llm.py` — Ollama caller (both tiers), structured-output parser
- `backend/agent/kernel.py` — orchestrator: rules → router → llm → validate → stream
- `backend/agent/routes.py` — `/api/agent/turn`, `/api/agent/suggest`
- `frontend/lib/agent/grammar.ts` — TS mirror of action types
- `frontend/lib/agent/trust.ts` — TS mirror of trust table
- `frontend/lib/agent/dispatcher.ts` — receives action, routes to dispatch / api / nav, handles confirm
- `frontend/lib/agent/tierIndicator.tsx` — small UI bit reused by panel + run-doctor

**Modified**:
- `backend/main.py` — wire in `agent.routes`; deprecate `_inject_state_into_messages` in favor of new context module
- `frontend/lib/api.ts` — add `apiAgentTurn`

### Step 2 — promote AIAssistPanel

**Modified**:
- `frontend/components/AIAssistPanel.tsx` — switch to `agent.dispatcher`, drop `extract-actions` call
- `frontend/lib/api.ts` — remove deprecated `apiKitsChat`, `apiExtractActions`

### Step 3 — Cmd+K palette

**New**:
- `frontend/components/AgentPalette.tsx`
- `frontend/lib/agent/useGlobalShortcut.ts`

**Modified**:
- `frontend/app/explorer/layout.tsx` — mount `<AgentPalette />`

### Step 4 — plan card / confirm UX

**New**:
- `frontend/components/AgentPlanCard.tsx`
- `frontend/components/AgentToast.tsx` (auto-execute toast w/ undo)

**Modified**:
- `frontend/lib/agent/dispatcher.ts` — confirm flow

### Step 5 — inline banners

**New**:
- `frontend/components/AgentCoach.tsx`
- `frontend/lib/agent/triggers.ts` — banner trigger rules (deterministic)

**Modified**:
- `frontend/app/explorer/layout.tsx` — mount `<AgentCoach />`

### Step 6 — run-doctor

**New**:
- `backend/agent/diagnostic.py` — marker reading, failure summarisation
- `backend/agent/routes.py` (extend) — `/api/runs/{id}/markers`, `/failure-summary`
- `frontend/components/RunDoctor.tsx`

**Modified**:
- `frontend/app/explorer/monitor/page.tsx` — embed `<RunDoctor />`

### Step 7 — agent memory

**New**:
- `backend/agent/memory.py`
- `backend/agent/routes.py` (extend) — memory endpoints

**Modified**:
- `backend/main.py` — `init_db` adds `user_agent_memory` table; debounced writers on relevant state-change endpoints
- `frontend/lib/agent/dispatcher.ts` — read memory once on mount, pass into context

---

## 11. Build order & rough effort

| step | what | effort | user-visible |
|------|------|--------|--------------|
| 1 | kernel + grammar | 2-3 days | no |
| 2 | promote panel | 0.5 day | yes (panel knows everything now) |
| 3 | Cmd+K palette | 1 day | yes |
| 4 | plan card / confirm | 1 day | yes (safer mutations) |
| 5 | inline banners | 1-1.5 days | yes (proactive layer) |
| 6 | run-doctor | 2 days | yes |
| 7 | memory | 1 day | subtle |

**Total: ~9 working days** if nothing fights back. Realistically 12–14.

Each step is independently shippable (1→2→3 is usable on its own; 4 is a
safety upgrade; 5 adds proactivity; 6 closes the loop on monitoring; 7 is
polish).

---

## 12. Risks & open questions

1. **Ollama JSON reliability** — even with `qwen2.5-coder:7b`, the model will
   occasionally emit malformed JSON in the action block. Mitigation: regex
   extract → JSON.parse → on failure, fall back to "text reply only, no
   actions" with a discreet *"agent couldn't propose actions, retry?"* hint.

2. **State snapshot size** — full `AppState` with a fully-scanned `kitGroups`
   can be tens of KB. We'll need state compaction (§4.2) — strip empty fields,
   summarise `kitGroups` to counts unless a kit name appears in the user
   message.

3. **Banner fatigue** — too many banners feel naggy. Rule: max one banner
   visible per page, dismissed banners stay dismissed for the session.

4. **Auto-navigation surprise** — even with the breadcrumb, some users will
   hate it. Add a setting (in agent memory) `allow_auto_navigation: bool`,
   default `true`. If `false`, `goto_page` becomes `confirm` tier.

5. **Undo for `set_*` actions** — most state mutations are reversible by
   storing the prior value before dispatch. `scan_path` is harder (it wipes
   selections). For now: `scan_path` requires confirm, no undo.

6. **Concurrent state changes** — agent dispatches an action, user simultaneously
   clicks a checkbox. Last-write-wins on the reducer. Acceptable for v1; may
   want optimistic-locking later.

7. **Memory privacy** — `user_agent_memory` is per-user but readable by anyone
   with a JWT for that user. No new attack surface vs. existing project data.

8. **Heavy-tier latency perception** — `gpt-oss:20b` can take 20–60s. Risk:
   user thinks it's hung and refreshes. Mitigations: early `meta.tier` SSE
   event with expected time, visible cancel button, opportunistic streaming
   (start showing tokens as soon as they arrive even before the JSON action
   block is parsed). Also: heavy is never invoked silently — UI always
   announces it.

9. **Router miscalibration** — heuristics in §4.5 will be wrong at first.
   `router.py` is a pure function with unit tests; tune the heuristics from
   real traces (log every routing decision + outcome quality) over the first
   few weeks. No model change needed to recalibrate.

---

## 13. Out of scope (parking lot)

- **Cloud LLM fallback** — explicitly off for v1. Architecture leaves room.
- **Voice input** — same.
- **Macros / saved plans** — "save this 5-step plan as 'Standard 7nm setup'."
  Cool but later.
- **Multi-turn agentic loop** — agent runs a loop, dispatches, observes new
  state, plans next step. Powerful but high regression risk on small models.
  Single-turn for v1.
- **Cross-project recommendations** — "users with similar projects also did X."
  Needs more data than we have.
