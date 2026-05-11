"""Model tier router — fast (default) vs heavy (escalation).

Pure function: given the user message, the rule extractor's result, and the
turn context, decide which tier to ask. See AGENT_DESIGN.md §4.5.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import List, Literal, Optional

from .context import AgentTurnContext
from .grammar import AgentAction


Tier = Literal["fast", "heavy"]


@dataclass
class RoutingDecision:
    tier: Tier
    reason: str


_DIAGNOSTIC_VERBS = re.compile(r'\b(why|explain|summari[sz]e|compare|how come|what went wrong)\b', re.I)
_HEAVY_HINT_PHRASES = ("think harder", "use big model", "use heavy", "deeper plan")


def pick_tier(
    user_message: str,
    rule_actions: List[AgentAction],
    ctx: AgentTurnContext,
) -> RoutingDecision:
    """Return the tier the kernel should call. Heavy is the exception, not the rule."""

    # User-forced override always wins.
    if ctx.force_tier in ("fast", "heavy"):
        return RoutingDecision(ctx.force_tier, "user override")

    # Palette never escalates — latency would defeat the surface.
    if ctx.mode == "palette":
        return RoutingDecision("fast", "palette mode")

    msg = user_message or ""
    msg_lo = msg.lower()

    # User-forced via natural language.
    if any(p in msg_lo for p in _HEAVY_HINT_PHRASES):
        return RoutingDecision("heavy", "user requested heavier model")

    # Many partial actions from rules → multi-step plan, heavy more reliable.
    if len(rule_actions) > 3:
        return RoutingDecision("heavy", "multi-action plan")

    # Diagnostic intent + meaningful state to synthesise over.
    if _DIAGNOSTIC_VERBS.search(msg):
        if _has_large_diagnostic_context(ctx):
            return RoutingDecision("heavy", "diagnostic synthesis over large state")

    # Long, cross-region message with no high-confidence rules → likely needs planning.
    word_count = len(msg.split())
    if word_count > 30 and not rule_actions and _references_multiple_regions(msg_lo):
        return RoutingDecision("heavy", "cross-region ambiguous request")

    return RoutingDecision("fast", "default")


def _has_large_diagnostic_context(ctx: AgentTurnContext) -> bool:
    state = ctx.state
    selected = len(state.selected_kits)
    flows = len(state.selected_qa_flows)
    return selected >= 5 or flows >= 5 or ctx.run_id is not None


def _references_multiple_regions(msg_lo: str) -> bool:
    """Heuristic: does the message touch >1 distinct state region (kit / lsf / run / project)?"""
    regions = 0
    if re.search(r'\b(kit|kits|view|views|flow|flows|crossfire|valkit|runcv|partial_qa|vvk)\b', msg_lo):
        regions += 1
    if re.search(r'\b(lsf|queue|parallel|limit)\b', msg_lo):
        regions += 1
    if re.search(r'\b(run|submit|monitor|status|failed|failure)\b', msg_lo):
        regions += 1
    if re.search(r'\b(project|tech|customer|jira|release\s*date|dk\s*version)\b', msg_lo):
        regions += 1
    return regions >= 2
