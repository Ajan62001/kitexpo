"""Context assembly + state compaction.

The agent receives the full client state on every turn. This module turns it
into a compact representation suitable for an Ollama prompt, plus a typed
view that the rule extractor can introspect cheaply.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Set

from pydantic import BaseModel, Field


# Pages the kernel understands. Mirrors ALLOWED_PAGES in grammar.py.
PageName = str  # not Literal — accept anything; router filters later


class AgentSelectedKit(BaseModel):
    name: str
    type: str = ""
    selected_flows: List[str] = Field(default_factory=list)


class AgentKitGroup(BaseModel):
    kit_count: int = 0
    view_count: int = 0
    kit_names: List[str] = Field(default_factory=list)


class AgentState(BaseModel):
    """Compact, server-side view of the frontend AppState.

    The frontend serialises its full state into this shape on every turn.
    Anything not modelled here is ignored.
    """

    project_id: Optional[int] = None
    project_name: str = ""

    release_path: str = ""
    available_views: List[str] = Field(default_factory=list)
    available_qa_flows: List[str] = Field(default_factory=list)
    selected_views: List[str] = Field(default_factory=list)
    selected_qa_flows: List[str] = Field(default_factory=list)
    selected_kits: List[AgentSelectedKit] = Field(default_factory=list)

    # type → group summary. Frontend should send name lists; we cap below.
    kit_groups: Dict[str, AgentKitGroup] = Field(default_factory=dict)

    flow_paths: Dict[str, Dict[str, str]] = Field(default_factory=dict)

    project_details: Dict[str, Any] = Field(default_factory=dict)
    pvt_list_checker: Dict[str, Any] = Field(default_factory=dict)
    lsf_config: Dict[str, Any] = Field(default_factory=dict)

    # Per-page view state the active page publishes on mount. Structure-only
    # (what's selected, not the underlying data). See
    # frontend/lib/store.tsx :: PageContext. Empty when nothing's published.
    page_context: Dict[str, Any] = Field(default_factory=dict)


class AgentTurnContext(BaseModel):
    """The full per-turn input to the kernel."""

    page: str = ""
    state: AgentState = Field(default_factory=AgentState)
    run_id: Optional[int] = None
    history: List[Dict[str, str]] = Field(default_factory=list)
    # If the surface wants to bias model choice (palette = fast-only).
    mode: str = "chat"   # "chat" | "palette"
    force_tier: Optional[str] = None  # "fast" | "heavy" — user override


# ---------- Helpers used by rules + prompt builder ----------

def all_kit_names(state: AgentState) -> List[str]:
    return [n for g in state.kit_groups.values() for n in g.kit_names]


def selected_kit_names(state: AgentState) -> Set[str]:
    return {k.name for k in state.selected_kits}


def compact_state_for_prompt(state: AgentState, mention: str = "") -> Dict[str, Any]:
    """Strip empty fields and truncate kit lists for LLM consumption.

    If a kit name appears in `mention`, include it in full; otherwise the
    kit_groups summary is just type + count + first 3 names.
    """
    mention_lo = mention.lower()
    out: Dict[str, Any] = {}

    if state.project_name:
        out["project"] = state.project_name
    if state.release_path:
        out["release_path"] = state.release_path

    if state.available_qa_flows:
        out["available_qa_flows"] = state.available_qa_flows
    if state.selected_qa_flows:
        out["selected_qa_flows"] = state.selected_qa_flows

    if state.available_views:
        out["available_views"] = state.available_views
    if state.selected_views:
        out["selected_views"] = state.selected_views

    if state.kit_groups:
        groups: Dict[str, Any] = {}
        for type_, g in state.kit_groups.items():
            kit_summary: Dict[str, Any] = {"count": g.kit_count}
            if any(name.lower() in mention_lo for name in g.kit_names):
                kit_summary["names"] = g.kit_names
            else:
                kit_summary["sample"] = g.kit_names[:3]
            groups[type_] = kit_summary
        out["kit_groups"] = groups

    if state.selected_kits:
        out["selected_kits"] = [
            {"name": k.name, "type": k.type, "flows": k.selected_flows}
            for k in state.selected_kits[:25]
        ]
        if len(state.selected_kits) > 25:
            out["selected_kits_truncated"] = len(state.selected_kits) - 25

    if state.flow_paths:
        non_empty = {f: cfg for f, cfg in state.flow_paths.items() if any(cfg.values())}
        if non_empty:
            out["flow_paths"] = non_empty

    pd_non_empty = {k: v for k, v in state.project_details.items() if v}
    if pd_non_empty:
        out["project_details"] = pd_non_empty

    if state.lsf_config:
        lsf_out = {}
        if state.lsf_config.get("queues"):
            lsf_out["queues"] = state.lsf_config["queues"]
        if state.lsf_config.get("parallel_job_limits"):
            lsf_out["parallel_job_limits"] = state.lsf_config["parallel_job_limits"]
        if lsf_out:
            out["lsf"] = lsf_out

    # page_context is intentionally compact — pass through whichever per-page
    # slice has data so the LLM can ground answers in the active view.
    if state.page_context:
        non_empty = {k: v for k, v in state.page_context.items() if v}
        if non_empty:
            out["page_context"] = non_empty

    return out
