"""Trust tier table — maps each action type to (side_effect, trust).

The trust tier decides UX flow on the frontend:
- auto         : execute immediately, show toast with undo
- confirm      : single-click confirmation in a plan card
- hard_confirm : typed confirmation required (destructive)

Keep in sync with frontend/lib/agent/trust.ts.
"""

from __future__ import annotations

from typing import Dict, Tuple

from .grammar import SideEffect, TrustTier


TRUST_TABLE: Dict[str, Tuple[SideEffect, TrustTier]] = {
    # Navigation
    "goto_page":          ("navigation", "auto"),

    # Project — anything touching the DB is at least confirm
    "open_project":       ("api",        "confirm"),
    "create_project":     ("api",        "confirm"),
    "set_project_detail": ("state",      "auto"),
    "set_pvt_field":      ("state",      "auto"),
    "delete_project":     ("api",        "hard_confirm"),

    # Kit — local state edits are auto, the path scan wipes selections so confirm
    "scan_path":          ("api",        "confirm"),
    "select_kit":         ("state",      "auto"),
    "deselect_kit":       ("state",      "auto"),
    "set_group_kits":     ("state",      "auto"),
    "clear_kits":         ("state",      "confirm"),
    "set_views":          ("state",      "auto"),
    "set_qa_flows":       ("state",      "auto"),
    "set_kit_flows":      ("state",      "auto"),
    "set_flow_path":      ("state",      "auto"),

    # LSF
    "set_lsf_queues":     ("state",      "auto"),
    "set_parallel_limit": ("state",      "auto"),

    # Run — submit kicks off real work, delete is destructive
    "submit_run":         ("api",        "hard_confirm"),
    "refresh_run":        ("api",        "auto"),
    "set_run_status":     ("api",        "confirm"),
    "delete_run":         ("api",        "hard_confirm"),

    # Lib Compare — pure view-state edits are auto; corner add reads a file so confirm
    "select_compare_cell":   ("navigation", "auto"),
    "select_compare_arc":    ("navigation", "auto"),
    "select_compare_metric": ("navigation", "auto"),
    "set_compare_view_mode": ("navigation", "auto"),
    "add_compare_corner":    ("navigation", "confirm"),

    # Diagnostic — readonly, just produces text
    "explain_state":      ("readonly",   "auto"),

    # Auth
    "logout":             ("state",      "confirm"),
}
