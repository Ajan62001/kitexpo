"""Agent kernel — orchestrates one turn end-to-end.

Pipeline:
  1. Rule extractor (deterministic, fast).
  2. If rules give high-confidence actions → templated reply, no LLM.
  3. Else router picks fast/heavy tier.
  4. LLM streams a `text --- json` reply.
  5. Validator coerces actions; malformed entries are dropped.
  6. Output streamed as SSE events.
"""

from __future__ import annotations

import asyncio
import json
from typing import Any, AsyncGenerator, Dict, List

from . import llm, rules, router
from .context import AgentTurnContext, compact_state_for_prompt
from .grammar import AgentAction, validate_actions


# Confidence threshold above which we bypass the LLM entirely.
RULE_BYPASS_THRESHOLD = 0.8


async def run_turn(ctx: AgentTurnContext, user_message: str) -> AsyncGenerator[Dict[str, Any], None]:
    """Yield SSE event payloads (dicts).

    Event shapes:
      {"meta":  {tier: "rule"|"fast"|"heavy", model?: str}}
      {"text":  "...chunk..."}
      {"actions": [...]}    // emitted once near the end
      {"error": "..."}      // on failure
      {"done": true}        // always last
    """
    user_message = (user_message or "").strip()
    if not user_message:
        yield {"error": "empty message"}
        yield {"done": True}
        return

    # ── 1. Rules ──────────────────────────────────────────────────────────
    rule_actions = rules.extract(user_message, ctx.state, page=ctx.page)
    high_conf = [a for a in rule_actions if a.confidence >= RULE_BYPASS_THRESHOLD]

    if high_conf:
        # Cheap, deterministic path. Stream a templated reply.
        yield {"meta": {"tier": "rule"}}
        reply = _templated_reply(high_conf)
        for chunk in _chunk_text(reply, size=24):
            yield {"text": chunk}
        yield {"actions": [a.model_dump() for a in high_conf]}
        yield {"done": True}
        return

    # ── 2. Route to fast/heavy ────────────────────────────────────────────
    decision = router.pick_tier(user_message, rule_actions, ctx)

    status = await llm.ollama_status()
    if not status["available"]:
        yield {"error": "Ollama not running. Start it with: ollama serve"}
        yield {"done": True}
        return
    if not status["models"]:
        yield {"error": "No Ollama models installed. Run: ollama pull qwen2.5-coder:7b"}
        yield {"done": True}
        return

    model = llm.resolve_model(decision.tier, status["models"])
    if not model:
        yield {"error": "No suitable Ollama model available"}
        yield {"done": True}
        return

    # Tell the surface up-front so a heavy-tier "thinking…" indicator can show.
    expected = 30 if decision.tier == "heavy" else 5
    yield {"meta": {"tier": decision.tier, "model": model,
                    "expected_seconds": expected, "reason": decision.reason}}

    # ── 3. Build prompt + stream ─────────────────────────────────────────
    state_compact = compact_state_for_prompt(ctx.state, mention=user_message)
    messages = llm.build_messages(
        user_message=user_message,
        history=ctx.history,
        state_compact=state_compact,
        page=ctx.page,
        run_id=ctx.run_id,
    )

    full = ""
    err: str = ""
    async for kind, payload in llm.stream_chat(model, messages):
        if kind == "text":
            full += payload
            yield {"text": payload}
        elif kind == "error":
            err = payload
            break
        elif kind == "done":
            break

    if err:
        yield {"error": err}
        yield {"done": True}
        return

    # ── 4. Parse + validate actions ───────────────────────────────────────
    text, raw_actions = llm.split_text_and_actions(full)
    actions = validate_actions(raw_actions)

    # If the user reply text differs from what we streamed, keep the streamed
    # version — surfaces have already shown it. We just emit the action list.
    if actions:
        yield {"actions": [a.model_dump() for a in actions]}

    yield {"done": True}


# ---------- Helpers ----------

def _templated_reply(actions: List[AgentAction]) -> str:
    """Short user-facing message when rules handle the turn without the LLM."""
    if len(actions) == 1:
        return actions[0].description + "."
    bullets = "\n".join(f"- {a.description}" for a in actions)
    return f"Applying {len(actions)} changes:\n{bullets}"


def _chunk_text(text: str, size: int = 24):
    for i in range(0, len(text), size):
        yield text[i : i + size]
