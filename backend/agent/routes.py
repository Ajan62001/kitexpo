"""FastAPI routes for the agent kernel.

Exposes:
  POST /api/agent/turn       — SSE streaming chat turn
  POST /api/agent/suggest    — non-streaming, returns proposed actions for a banner
"""

from __future__ import annotations

import json
from typing import Any, AsyncGenerator, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from . import rules
from .context import AgentState, AgentTurnContext, compact_state_for_prompt
from .grammar import validate_actions
from .kernel import run_turn


router = APIRouter(prefix="/api/agent", tags=["agent"])


# ---------- Request shapes ----------

class TurnRequest(BaseModel):
    user_message: str
    page: str = ""
    state: AgentState = Field(default_factory=AgentState)
    run_id: Optional[int] = None
    history: List[Dict[str, str]] = Field(default_factory=list)
    mode: str = "chat"
    force_tier: Optional[str] = None


class SuggestRequest(BaseModel):
    page: str = ""
    state: AgentState = Field(default_factory=AgentState)
    user_message: str = ""   # optional seed; banners often supply a fixed phrase
    run_id: Optional[int] = None


# ---------- Helpers ----------

def _ctx_from(req: TurnRequest) -> AgentTurnContext:
    return AgentTurnContext(
        page=req.page,
        state=req.state,
        run_id=req.run_id,
        history=req.history,
        mode=req.mode,
        force_tier=req.force_tier,
    )


def _sse(event: Dict[str, Any]) -> str:
    return f"data: {json.dumps(event, default=str)}\n\n"


# ---------- Routes ----------
# main.py includes this router AFTER defining get_current_user, so this import
# is safe and resolves at decoration time.
from main import get_current_user   # type: ignore  # noqa: E402


@router.post("/turn")
async def agent_turn(req: TurnRequest, current_user=Depends(get_current_user)):
    """Streaming SSE turn. See AGENT_DESIGN.md §4 for the event shapes."""
    ctx = _ctx_from(req)

    async def gen() -> AsyncGenerator[str, None]:
        try:
            async for event in run_turn(ctx, req.user_message):
                yield _sse(event)
        except Exception as e:   # pragma: no cover — defensive
            yield _sse({"error": str(e)})
            yield _sse({"done": True})
        yield "data: [DONE]\n\n"

    return StreamingResponse(gen(), media_type="text/event-stream")


@router.post("/suggest")
async def agent_suggest(req: SuggestRequest, current_user=Depends(get_current_user)):
    """Non-streaming: run rules only and return proposed actions.

    Used by the inline-banner action buttons (Step 5) and by the palette as a
    cheap pre-filter. Never invokes the LLM — banners must be deterministic.
    """
    if not req.user_message.strip():
        return {"actions": []}
    actions = rules.extract(req.user_message, req.state, page=req.page)
    return {"actions": [a.model_dump() for a in actions]}
