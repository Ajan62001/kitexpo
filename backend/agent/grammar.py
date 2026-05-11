"""Action grammar — the typed catalog of every mutation the agent can propose.

Each action has a `type` (string), `args` (dict), `side_effect`, `trust`, and
`description`. The frontend has a TS mirror of this catalog in
`frontend/lib/agent/grammar.ts` — keep them in sync.
"""

from __future__ import annotations

import uuid
from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field

# ---------- Action type catalog ----------

# Side effect categories
SideEffect = Literal["state", "api", "navigation", "readonly"]

# Trust tiers
TrustTier = Literal["auto", "confirm", "hard_confirm"]


# Every action type recognised by the kernel.
# Keep in sync with frontend/lib/agent/grammar.ts ALLOWED_ACTION_TYPES.
ACTION_TYPES = {
    # Navigation
    "goto_page",
    # Project
    "open_project",
    "create_project",
    "set_project_detail",
    "set_pvt_field",
    "delete_project",
    # Kit
    "scan_path",
    "select_kit",
    "deselect_kit",
    "set_group_kits",
    "clear_kits",
    "set_views",
    "set_qa_flows",
    "set_kit_flows",
    "set_flow_path",
    # LSF
    "set_lsf_queues",
    "set_parallel_limit",
    # Run
    "submit_run",
    "refresh_run",
    "set_run_status",
    "delete_run",
    # Lib Compare (page-scoped — URL-driven)
    "select_compare_cell",
    "select_compare_arc",
    "select_compare_metric",
    "set_compare_view_mode",
    "add_compare_corner",
    # Diagnostic
    "explain_state",
    # Auth
    "logout",
}


# Pages the agent can navigate to.
ALLOWED_PAGES = {
    "projects", "kit", "project", "lsf", "run", "monitor",
    "reports", "data", "compare",
}


class AgentAction(BaseModel):
    """A single proposed action emitted by the agent."""

    id: str = Field(default_factory=lambda: uuid.uuid4().hex[:12])
    type: str
    args: Dict[str, Any] = Field(default_factory=dict)
    side_effect: SideEffect = "state"
    trust: TrustTier = "auto"
    description: str = ""
    rationale: Optional[str] = None
    # Internal — confidence from rule extractor (1.0 = certain). Not shown to user.
    confidence: float = 1.0


def validate_action(action: Dict[str, Any]) -> Optional[AgentAction]:
    """Best-effort validate-and-coerce. Returns None if the action is malformed.

    Rejects unknown types, fills in trust/side_effect from the static table,
    and clamps args to expected shapes per type.
    """
    from .trust import TRUST_TABLE

    t = action.get("type")
    if not isinstance(t, str) or t not in ACTION_TYPES:
        return None

    args = action.get("args") or {}
    if not isinstance(args, dict):
        return None

    # Type-specific arg validation. Reject if required args are missing or
    # have the wrong shape — better to drop a malformed action than apply it.
    if not _validate_args(t, args):
        return None

    side_effect, trust = TRUST_TABLE[t]

    return AgentAction(
        type=t,
        args=args,
        side_effect=side_effect,
        trust=trust,
        description=str(action.get("description") or _default_description(t, args)),
        rationale=action.get("rationale"),
        confidence=float(action.get("confidence", 1.0)),
    )


def _validate_args(t: str, args: Dict[str, Any]) -> bool:
    """Per-type argument shape check. Strict — return False to reject."""

    def _str(k: str) -> bool:
        return isinstance(args.get(k), str) and bool(args[k])

    def _list_of_str(k: str) -> bool:
        v = args.get(k)
        return isinstance(v, list) and all(isinstance(x, str) for x in v)

    if t == "goto_page":
        return _str("page") and args["page"] in ALLOWED_PAGES

    if t in ("open_project", "delete_project"):
        return isinstance(args.get("id"), int)

    if t == "create_project":
        return _str("name")

    if t == "set_project_detail":
        return _str("field") and "value" in args

    if t == "set_pvt_field":
        return _str("field") and "value" in args

    if t == "scan_path":
        return _str("path")

    if t in ("select_kit", "deselect_kit"):
        return _str("name")

    if t == "set_group_kits":
        return _str("type") and isinstance(args.get("select"), bool)

    if t == "clear_kits":
        return True

    if t == "set_views":
        return _list_of_str("views")

    if t == "set_qa_flows":
        return _list_of_str("flows")

    if t == "set_kit_flows":
        return _str("kitName") and _list_of_str("flows")

    if t == "set_flow_path":
        return _str("flow") and isinstance(args.get("config"), dict)

    if t == "set_lsf_queues":
        return _list_of_str("queues")

    if t == "set_parallel_limit":
        return _str("flow") and isinstance(args.get("limit"), int)

    if t == "submit_run":
        return True

    if t == "refresh_run":
        return isinstance(args.get("id"), int)

    if t == "set_run_status":
        return (isinstance(args.get("id"), int) and _str("kit")
                and _str("flow") and _str("status"))

    if t == "delete_run":
        return isinstance(args.get("id"), int)

    if t == "select_compare_cell":
        return _str("cell")

    if t == "select_compare_arc":
        kind = args.get("kind")
        return kind in ("timing", "power") and _str("arc_key")

    if t == "select_compare_metric":
        kind = args.get("kind")
        return kind in ("timing", "power") and _str("metric")

    if t == "set_compare_view_mode":
        return args.get("mode") in ("sidebyside", "interleaved", "heatmap", "interpolate")

    if t == "add_compare_corner":
        return _str("file_path")

    if t == "explain_state":
        # topic optional
        return True

    if t == "logout":
        return True

    return False


def _default_description(t: str, args: Dict[str, Any]) -> str:
    """User-facing summary when the LLM didn't provide one."""
    if t == "goto_page":
        return f"Open {args['page']} page"
    if t == "open_project":
        return f"Open project #{args['id']}"
    if t == "create_project":
        return f"Create project '{args['name']}'"
    if t == "set_project_detail":
        return f"Set {args['field']} to {args['value']!r}"
    if t == "set_pvt_field":
        return f"Set PVT {args['field']} to {args['value']!r}"
    if t == "delete_project":
        return f"Delete project #{args['id']}"
    if t == "scan_path":
        return f"Scan kits at {args['path']}"
    if t == "select_kit":
        return f"Select kit {args['name']}"
    if t == "deselect_kit":
        return f"Deselect kit {args['name']}"
    if t == "set_group_kits":
        verb = "select all" if args.get("select") else "deselect all"
        return f"{verb} {args['type']} kits"
    if t == "clear_kits":
        return "Clear all selected kits"
    if t == "set_views":
        return f"Set views ({len(args['views'])})"
    if t == "set_qa_flows":
        return f"Set QA flows ({', '.join(args['flows']) or 'none'})"
    if t == "set_kit_flows":
        return f"Set flows on {args['kitName']}: {', '.join(args['flows']) or 'none'}"
    if t == "set_flow_path":
        return f"Set path for {args['flow']}"
    if t == "set_lsf_queues":
        return f"Set LSF queues ({', '.join(args['queues'])})"
    if t == "set_parallel_limit":
        return f"Parallel limit {args['flow']} = {args['limit']}"
    if t == "submit_run":
        return "Submit the run"
    if t == "refresh_run":
        return f"Refresh run #{args['id']}"
    if t == "set_run_status":
        return f"Set {args['kit']}/{args['flow']} status to {args['status']}"
    if t == "delete_run":
        return f"Delete run #{args['id']}"
    if t == "select_compare_cell":
        return f"Open cell {args['cell']} in Lib Compare"
    if t == "select_compare_arc":
        return f"Select {args['kind']} arc {args['arc_key']}"
    if t == "select_compare_metric":
        return f"Switch {args['kind']} metric to {args['metric']}"
    if t == "set_compare_view_mode":
        return f"Switch view to {args['mode']}"
    if t == "add_compare_corner":
        label = args.get("label")
        return f"Add corner {label or args['file_path']}"
    if t == "explain_state":
        topic = args.get("topic")
        return f"Explain {topic}" if topic else "Explain current state"
    if t == "logout":
        return "Log out"
    return t


def validate_actions(raw: List[Dict[str, Any]]) -> List[AgentAction]:
    """Filter+coerce a list. Drops invalid entries silently."""
    out: List[AgentAction] = []
    for r in raw or []:
        if not isinstance(r, dict):
            continue
        v = validate_action(r)
        if v is not None:
            out.append(v)
    return out
