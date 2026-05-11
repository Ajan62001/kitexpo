"""Ollama caller + structured-output parser.

The agent uses a `text --- json` split rather than tool-calling — see
AGENT_DESIGN.md §4.3 for why.
"""

from __future__ import annotations

import json
import os
import re
from typing import Any, AsyncGenerator, Dict, List, Optional, Tuple

import httpx


OLLAMA_HOST = os.getenv("OLLAMA_HOST", "http://localhost:11434")
# Fast tier — small, structured-output capable.
OLLAMA_MODEL_FAST = os.getenv("OLLAMA_MODEL_FAST", os.getenv("OLLAMA_MODEL", "qwen2.5-coder:7b"))
# Heavy tier — slow, only invoked when the router escalates.
OLLAMA_MODEL_HEAVY = os.getenv("OLLAMA_MODEL_HEAVY", "gpt-oss:20b")


# ---------- Status ----------

async def ollama_status() -> Dict[str, Any]:
    """Mirror of main._ollama_status — kept here so the agent module is standalone."""
    try:
        async with httpx.AsyncClient(timeout=5) as client:
            r = await client.get(f"{OLLAMA_HOST}/api/tags")
            if r.status_code != 200:
                return {"available": False, "models": []}
            models = [m["name"] for m in r.json().get("models", [])]
            return {"available": True, "models": models}
    except Exception:
        return {"available": False, "models": []}


def resolve_model(tier: str, available_models: List[str]) -> Optional[str]:
    """Pick a model for the requested tier. Falls back to the first available."""
    target = OLLAMA_MODEL_FAST if tier == "fast" else OLLAMA_MODEL_HEAVY
    if target in available_models:
        return target
    # Substring match — handles tag suffixes like ":7b-instruct".
    base = target.split(":")[0]
    for m in available_models:
        if m.startswith(base):
            return m
    # Fall back to the first installed model — better than 503.
    if available_models:
        return available_models[0]
    return None


# ---------- Prompt builder ----------

SYSTEM_PROMPT = (
    "You are an assistant inside Quest Kit Explorer, a kit-management web app.\n"
    "The user's current state is provided as JSON in <state> tags.\n"
    "You can propose ACTIONS the app should take from a fixed catalog.\n"
    "\n"
    "Reply in TWO parts separated by a line containing only ---:\n"
    "  1. A 1-2 sentence natural reply to the user.\n"
    "  2. A JSON array of actions, each: "
    '{"type": "...", "args": {...}, "description": "..."}\n'
    "If no action is needed, return an empty array [].\n"
    "\n"
    "Rules:\n"
    "- Only use action types from the catalog below. Never invent.\n"
    "- Never reference kit names that don't appear in the state.\n"
    "- Be concise. The reply text is shown verbatim above any actions.\n"
)

# Compact catalog injected into the prompt — the LLM needs this even though the
# kernel re-validates everything afterwards.
ACTION_CATALOG = """\
Available action types (each with required args):
  goto_page             {page: "projects"|"kit"|"project"|"lsf"|"run"|"monitor"|"reports"|"data"|"compare"}
  open_project          {id: int}
  create_project        {name: str}
  set_project_detail    {field: str, value: str}
  set_pvt_field         {field: str, value: str}
  scan_path             {path: str}
  select_kit            {name: str}        // kit must exist in state.kit_groups
  deselect_kit          {name: str}
  set_group_kits        {type: str, select: bool}    // e.g. type="FLK"
  clear_kits            {}
  set_views             {views: [str]}     // replaces full list
  set_qa_flows          {flows: [str]}     // replaces full list
  set_kit_flows         {kitName: str, flows: [str]}
  set_flow_path         {flow: str, config: {path?: str, cell_list_path?: str, pvt_list_path?: str}}
  set_lsf_queues        {queues: [str]}
  set_parallel_limit    {flow: str, limit: int}
  submit_run            {}
  refresh_run           {id: int}
  set_run_status        {id: int, kit: str, flow: str, status: str}
  delete_run            {id: int}
  select_compare_cell   {cell: str}                                              // Lib Compare — opens this cell
  select_compare_arc    {kind: "timing"|"power", arc_key: str}                   // arc_key as listed in page_context.compare.timing/power.arcKey
  select_compare_metric {kind: "timing"|"power", metric: str}                    // e.g. "cell_rise", "rise_power"
  set_compare_view_mode {mode: "sidebyside"|"interleaved"|"heatmap"|"interpolate"}
  add_compare_corner    {file_path: str, label?: str}                            // .lib path; user must confirm
  explain_state         {topic?: str}
  logout                {}

When state.page_context is populated it summarises the user's active view —
prefer page-scoped actions over goto_page when the user is already there.
"""


def build_messages(
    user_message: str,
    history: List[Dict[str, str]],
    state_compact: Dict[str, Any],
    page: str,
    run_id: Optional[int],
) -> List[Dict[str, str]]:
    """Assemble the full message list for an Ollama /api/chat request."""
    state_json = json.dumps(state_compact, indent=2, default=str)
    state_block = f"<state page={page!r}"
    if run_id is not None:
        state_block += f' run_id="{run_id}"'
    state_block += f">\n{state_json}\n</state>\n\n"

    system = SYSTEM_PROMPT + "\n" + ACTION_CATALOG

    msgs: List[Dict[str, str]] = [{"role": "system", "content": system}]

    # Trim history — last 8 turns, alternating roles, drop empty.
    trimmed = [m for m in (history or []) if m.get("content")][-8:]
    for m in trimmed:
        role = m.get("role")
        if role in ("user", "assistant"):
            msgs.append({"role": role, "content": m["content"]})

    # State block always lands prefixed to the LATEST user message.
    msgs.append({"role": "user", "content": state_block + user_message})

    return msgs


# ---------- Streaming call ----------

async def stream_chat(
    model: str,
    messages: List[Dict[str, str]],
    timeout: float = 180,
) -> AsyncGenerator[Tuple[str, str], None]:
    """Yield (kind, payload) tuples.

    kind == "text"  → next text chunk from the model
    kind == "error" → an error string; stream ends after this
    kind == "done"  → emitted exactly once at the end
    """
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            async with client.stream(
                "POST",
                f"{OLLAMA_HOST}/api/chat",
                json={"model": model, "messages": messages, "stream": True},
            ) as response:
                if response.status_code != 200:
                    body = await response.aread()
                    try:
                        err = json.loads(body).get("error", f"Ollama HTTP {response.status_code}")
                    except Exception:
                        err = f"Ollama HTTP {response.status_code}"
                    yield ("error", err)
                    yield ("done", "")
                    return
                async for line in response.aiter_lines():
                    if not line:
                        continue
                    try:
                        data = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if data.get("error"):
                        yield ("error", data["error"])
                        break
                    text = data.get("message", {}).get("content", "")
                    if text:
                        yield ("text", text)
                    if data.get("done"):
                        break
    except Exception as e:
        yield ("error", str(e))
    yield ("done", "")


# ---------- Output parsing ----------

_JSON_ARRAY_RE = re.compile(r'\[\s*(?:\{.*?\}\s*,?\s*)*\]', re.DOTALL)


def split_text_and_actions(full_response: str) -> Tuple[str, List[Dict[str, Any]]]:
    """Parse the model's `text --- json` response.

    Tolerant: if the separator is missing or the JSON is malformed, we return
    the entire response as text and an empty action list. The kernel will
    decide whether to retry on the heavy tier.
    """
    if not full_response:
        return "", []

    # Preferred form: split on a line that is exactly "---"
    parts = re.split(r'(?m)^\s*-{3,}\s*$', full_response, maxsplit=1)
    text = parts[0].strip()
    rest = parts[1].strip() if len(parts) > 1 else ""

    # If no separator, look for a trailing JSON array anywhere in the response.
    actions: List[Dict[str, Any]] = []
    for candidate in ([rest] if rest else []) + _candidate_arrays(full_response):
        try:
            parsed = json.loads(candidate)
        except json.JSONDecodeError:
            continue
        if isinstance(parsed, list):
            actions = [a for a in parsed if isinstance(a, dict)]
            break

    # If we found actions via fallback (no separator), also strip the array
    # text from the user-facing reply.
    if actions and not rest:
        for candidate in _candidate_arrays(full_response):
            text = text.replace(candidate, "").strip()

    if not text:
        text = "Done." if actions else ""

    return text, actions


def _candidate_arrays(s: str) -> List[str]:
    return [m.group(0) for m in _JSON_ARRAY_RE.finditer(s)]
