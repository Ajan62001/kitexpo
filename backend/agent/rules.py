"""Deterministic rule extractor.

Runs *before* any LLM call. If rules return high-confidence actions, the
kernel skips the LLM entirely and replies with a templated message.

Rules cover the categories from AGENT_DESIGN.md §5.1:
- Selection verbs (kits, kit-groups by type, all-of-X)
- Flow verbs (enable/disable QA flows, delta operations)
- View verbs
- Path setters (CROSSFIRE/RUNCV/VALKIT/PARTIAL_QA)
- Project field setters (tech, customer)
- LSF (queues, parallel limits)
- Navigation (goto_page)
- Run ops (submit, refresh)
- Diagnostic (explain)
"""

from __future__ import annotations

import re
from typing import Any, Dict, List, Optional, Tuple

from .context import AgentState, all_kit_names, selected_kit_names
from .grammar import ALLOWED_PAGES, AgentAction, validate_action


# ---------- Lexicon ----------

_SELECT_WORDS = {
    "select", "enable", "add", "turn on", "activate",
    "pick", "choose", "apply", "include",
}
_DESELECT_WORDS = {
    "deselect", "disable", "remove", "turn off", "deactivate",
    "clear", "uncheck", "unselect", "exclude", "skip", "drop",
}

_PAGE_ALIASES = {
    "projects": "projects", "project list": "projects",
    "kit": "kit", "kits": "kit", "kit page": "kit",
    "project page": "project", "project details": "project", "details": "project",
    "lsf": "lsf", "queue": "lsf", "queues": "lsf",
    "run": "run", "submit": "run", "submission": "run",
    "monitor": "monitor", "monitoring": "monitor", "status": "monitor",
    "reports": "reports", "report": "reports",
    "data": "data", "data explorer": "data",
    "compare": "compare", "lib compare": "compare",
}

_NAV_VERBS = {"go", "open", "navigate", "switch", "show me", "take me to", "jump to"}

# Flow → kind. Used in path-setter rule.
_PATH_FLOWS = {"VALKIT", "RUNCV", "CROSSFIRE"}
_DUAL_PATH_FLOWS = {"PARTIAL_QA"}

# Project detail field aliases (loose match — keys mirror frontend ProjectDetails).
_PROJECT_FIELD_ALIASES = {
    "tech": "tech",
    "technology": "tech",
    "customer": "customer",
    "targeted customer": "targeted_customer",
    "release date": "release_date",
    "dk version": "dk_version",
    "delete data": "delete_data",
    "jira": "jira_number",
    "jira number": "jira_number",
    "jira url": "jira_url",
    "scope file": "scope_file",
    "run job path": "run_job_path",
    "sc common dk path": "sc_common_dk_path",
}


# ---------- Public entry ----------

def extract(message: str, state: AgentState, page: str = "") -> List[AgentAction]:
    """Run all deterministic rules. Returns 0+ actions, sorted by confidence."""
    if not message or not message.strip():
        return []

    text = message.strip()
    lo = text.lower()

    actions: List[AgentAction] = []

    # 1. Path setters — independent of intent verbs
    actions += _path_setter_rules(lo, state)

    # 2. Per-kit flow assignment (e.g. "run CROSSFIRE on FLK_X")
    per_kit = _per_kit_flow_rules(lo, state)
    if per_kit:
        actions += per_kit
        return _dedupe(actions)

    # 3. Project field setters
    actions += _project_field_rules(text, lo)

    # 4. LSF rules
    actions += _lsf_rules(lo)

    # 5. Run operations (submit / refresh)
    actions += _run_op_rules(lo)

    # 6. Navigation
    actions += _navigation_rules(lo, current_page=page)

    # 7. General select/deselect (kits / flows / views)
    actions += _selection_rules(lo, state)

    return _dedupe(actions)


# ---------- Rule implementations ----------

def _path_setter_rules(lo: str, state: AgentState) -> List[AgentAction]:
    out: List[AgentAction] = []
    for flow in (_PATH_FLOWS | _DUAL_PATH_FLOWS):
        flo = flow.lower()
        if flo not in lo:
            continue

        # "FLOW path (to|is|=|:) /path"
        m = re.search(rf'\b{re.escape(flo)}\b.*?(?:path\s+)?(?:to|is|=|:)\s*(/\S+)', lo)
        if not m:
            # "/path for FLOW"
            m = re.search(rf'(/\S+)\s+(?:for|as|to)\s+{re.escape(flo)}\b', lo)
        if m:
            path = m.group(1)
            out.append(_mk("set_flow_path",
                           {"flow": flow, "config": {"path": path}},
                           desc=f"Set {flow} path to {path}",
                           conf=0.9))
    return out


def _per_kit_flow_rules(lo: str, state: AgentState) -> List[AgentAction]:
    """e.g. 'run CROSSFIRE and VALKIT on FLK_top_v1'."""
    flows = [f for f in state.available_qa_flows if f.lower() in lo]
    kits = [k for k in all_kit_names(state) if k.lower() in lo]
    if not flows or not kits:
        return []

    cue = (re.search(r'\brun\b', lo) or re.search(r'\bconfigure\b', lo)
           or re.search(r'\bassign\b', lo)
           or (re.search(r'\b(on|for|with|using)\b', lo)
               and re.search(r'\b(flow|flows|run)\b', lo)))
    if not cue:
        return []

    return [
        _mk("set_kit_flows",
            {"kitName": k, "flows": flows},
            desc=f"Set {k} flows: {', '.join(flows)}",
            conf=0.85)
        for k in kits
    ]


def _project_field_rules(text: str, lo: str) -> List[AgentAction]:
    out: List[AgentAction] = []
    for alias, field in sorted(_PROJECT_FIELD_ALIASES.items(), key=lambda x: -len(x[0])):
        # "set <alias> to/= <value>" or "<alias> is <value>"
        m = re.search(rf'\b{re.escape(alias)}\b\s*(?:to|=|is|:)\s*([^\s,;.][^,;.]*)', lo)
        if not m:
            continue
        # Find the same span in the original-case text to preserve casing
        start = m.start(1)
        end = m.end(1)
        value = text[start:end].strip(' \t"\'').strip()
        if not value:
            continue
        out.append(_mk("set_project_detail",
                       {"field": field, "value": value},
                       desc=f"Set {field} to {value!r}",
                       conf=0.8))
    return out


def _lsf_rules(lo: str) -> List[AgentAction]:
    out: List[AgentAction] = []

    # "add queue <name>" / "use queue <name>"
    m = re.search(r'\b(?:add|use|set)\s+queue\s+([\w\-]+)', lo)
    if m:
        q = m.group(1)
        out.append(_mk("set_lsf_queues",
                       {"queues": [q]},
                       desc=f"Set LSF queue to {q}",
                       conf=0.7))

    # "parallel limit (for FLOW) = N"  /  "set FLOW limit to N"
    m = re.search(r'\b(?:parallel\s+)?limit\s+(?:for\s+)?(\w+)\s*(?:=|to|is|:)\s*(\d+)', lo)
    if not m:
        m = re.search(r'\b(\w+)\s+(?:parallel\s+)?limit\s*(?:=|to|is|:)\s*(\d+)', lo)
    if m:
        flow_token = m.group(1).upper()
        n = int(m.group(2))
        # Only accept known flow names; otherwise drop the rule.
        if flow_token in {"CROSSFIRE", "DATASHEETCHECKER", "NDM_GENERATION",
                          "PARTIAL_QA", "RUNCV", "VALKIT", "VVK"}:
            out.append(_mk("set_parallel_limit",
                           {"flow": flow_token, "limit": n},
                           desc=f"Parallel limit {flow_token} = {n}",
                           conf=0.8))

    return out


def _run_op_rules(lo: str) -> List[AgentAction]:
    out: List[AgentAction] = []
    if re.search(r'\bsubmit(?:\s+(?:the\s+)?run)?\b', lo):
        out.append(_mk("submit_run", {},
                       desc="Submit the run",
                       conf=0.6))
    if re.search(r'\brefresh\s+(?:the\s+)?run\b', lo):
        out.append(_mk("refresh_run", {"id": -1},
                       desc="Refresh current run",
                       conf=0.5))  # caller will fill id; lower conf so LLM can override
    return out


def _navigation_rules(lo: str, current_page: str = "") -> List[AgentAction]:
    if not any(v in lo for v in _NAV_VERBS):
        return []
    # Find the longest matching alias.
    target: Optional[str] = None
    for alias in sorted(_PAGE_ALIASES.keys(), key=lambda x: -len(x)):
        if re.search(rf'\b{re.escape(alias)}\b', lo):
            target = _PAGE_ALIASES[alias]
            break
    if not target or target == current_page or target not in ALLOWED_PAGES:
        return []
    return [_mk("goto_page", {"page": target},
                desc=f"Open {target} page",
                conf=0.85)]


def _selection_rules(lo: str, state: AgentState) -> List[AgentAction]:
    intent = _intent(lo)
    if not intent:
        return []

    is_all = bool(re.search(r'\ball\b', lo))

    mentioned_flows = [f for f in state.available_qa_flows if f.lower() in lo]
    mentioned_views = [v for v in state.available_views if v.lower() in lo]
    mentioned_kits = [k for k in all_kit_names(state) if k.lower() in lo]
    mentioned_types = [t for t in state.kit_groups
                       if re.search(rf'\b{re.escape(t.lower())}\b', lo)]

    talks_flows = bool(re.search(r'\b(flow|flows|qa)\b', lo)) or bool(mentioned_flows)
    talks_kits = bool(re.search(r'\bkits?\b', lo)) or bool(mentioned_kits) or bool(mentioned_types)
    talks_views = bool(re.search(r'\bviews?\b', lo)) or bool(mentioned_views)

    selected_kit_set = selected_kit_names(state)
    out: List[AgentAction] = []

    # Kit-group selection (e.g. "select all FLK kits")
    if talks_kits and mentioned_types:
        for type_ in mentioned_types:
            out.append(_mk(
                "set_group_kits",
                {"type": type_, "select": intent == "select"},
                desc=f"{'Select' if intent == 'select' else 'Deselect'} all {type_} kits",
                conf=0.85,
            ))
        return out

    # Per-kit selection
    if talks_kits and mentioned_kits:
        for k in mentioned_kits:
            already = k in selected_kit_set
            if intent == "select" and not already:
                out.append(_mk("select_kit", {"name": k},
                               desc=f"Select kit {k}", conf=0.9))
            elif intent == "deselect" and already:
                out.append(_mk("deselect_kit", {"name": k},
                               desc=f"Deselect kit {k}", conf=0.9))
        if out:
            return out

    # "clear all kits"
    if talks_kits and intent == "deselect" and is_all and not mentioned_types:
        out.append(_mk("clear_kits", {},
                       desc="Clear all selected kits", conf=0.8))
        return out

    # Flow selection — replace the global list using current ± mentioned
    if talks_flows:
        if intent == "select" and is_all and not mentioned_flows:
            out.append(_mk("set_qa_flows",
                           {"flows": list(state.available_qa_flows)},
                           desc="Enable all QA flows", conf=0.85))
        elif intent == "deselect" and is_all and not mentioned_flows:
            out.append(_mk("set_qa_flows", {"flows": []},
                           desc="Disable all QA flows", conf=0.85))
        elif mentioned_flows:
            current = set(state.selected_qa_flows)
            if intent == "select":
                target = sorted(current | set(mentioned_flows))
            else:
                target = sorted(current - set(mentioned_flows))
            if list(state.selected_qa_flows) != target:
                out.append(_mk("set_qa_flows", {"flows": target},
                               desc=("Enable " if intent == "select" else "Disable ")
                                    + ", ".join(mentioned_flows),
                               conf=0.85))

    # View selection
    if talks_views:
        if intent == "select" and is_all and not mentioned_views:
            out.append(_mk("set_views", {"views": list(state.available_views)},
                           desc="Select all views", conf=0.85))
        elif intent == "deselect" and is_all and not mentioned_views:
            out.append(_mk("set_views", {"views": []},
                           desc="Clear all views", conf=0.85))
        elif mentioned_views:
            current = set(state.selected_views)
            if intent == "select":
                target = sorted(current | set(mentioned_views))
            else:
                target = sorted(current - set(mentioned_views))
            if list(state.selected_views) != target:
                out.append(_mk("set_views", {"views": target},
                               desc=("Add views: " if intent == "select" else "Remove views: ")
                                    + ", ".join(mentioned_views),
                               conf=0.8))

    return out


# ---------- Helpers ----------

def _intent(lo: str) -> str:
    """Return 'select' or 'deselect' based on which verb appears earliest."""
    def first_match(words: set) -> int:
        best = 10**9
        for w in words:
            m = re.search(rf'\b{re.escape(w)}\b', lo)
            if m and m.start() < best:
                best = m.start()
        return best
    s = first_match(_SELECT_WORDS)
    d = first_match(_DESELECT_WORDS)
    if s == 10**9 and d == 10**9:
        return ""
    if s < d:
        return "select"
    if d < s:
        return "deselect"
    return ""


def _mk(t: str, args: Dict[str, Any], desc: str = "", conf: float = 1.0) -> AgentAction:
    """Build an AgentAction routed through the validator (so trust tier is right)."""
    a = validate_action({"type": t, "args": args, "description": desc, "confidence": conf})
    if a is None:
        # Should never happen for well-formed inputs; raise so we catch it in tests.
        raise ValueError(f"rule produced invalid action: {t} {args!r}")
    return a


def _dedupe(actions: List[AgentAction]) -> List[AgentAction]:
    """Remove duplicates by (type, args), keeping the first (highest conf)."""
    seen: set = set()
    out: List[AgentAction] = []
    actions_sorted = sorted(actions, key=lambda a: -a.confidence)
    for a in actions_sorted:
        key = (a.type, _frozen(a.args))
        if key in seen:
            continue
        seen.add(key)
        out.append(a)
    return out


def _frozen(d: Any) -> Any:
    """Make a dict/list hashable for dedup keys."""
    if isinstance(d, dict):
        return tuple(sorted((k, _frozen(v)) for k, v in d.items()))
    if isinstance(d, list):
        return tuple(_frozen(v) for v in d)
    return d


# ---------- Confidence helper used by router ----------

def max_confidence(actions: List[AgentAction]) -> float:
    return max((a.confidence for a in actions), default=0.0)
