"""
api/voice_routes.py — Voice Studio validate + mock run.
"""

from __future__ import annotations

import logging
import time
from typing import Any, Dict, List, Literal, Optional
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field, model_validator

from app.eval.store import create_run_row, finish_run_row, insert_log_event
from app.logging_context import clear_all_context, set_workflow_context
from app.schemas import VoiceAgentDefinition
from app.voice import (
    VoiceValidationError,
    map_vapi_outcome,
    resolve_voice_agent,
    run_voice_agent,
    validate_voice_agent,
)
from app.runtime.workflow_resume import WorkflowResumeError, resume_waiting_workflow

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/voice", tags=["voice"])


class VoiceValidateRequest(BaseModel):
    agent: VoiceAgentDefinition


class VoiceValidateResponse(BaseModel):
    valid: bool
    errors: List[str] = Field(default_factory=list)


class VoiceRunRequest(BaseModel):
    voice_agent_id: Optional[UUID] = Field(
        default=None,
        description="UUID of a voice agent saved in Supabase voice_agents.",
    )
    agent: Optional[VoiceAgentDefinition] = Field(
        default=None,
        description="Inline voice agent DSL.",
    )
    input: Dict[str, Any] = Field(
        default_factory=dict,
        description="Per-call caller data (customer_name, phone, outstanding_amount, due_date).",
    )

    @model_validator(mode="after")
    def require_agent_or_id(self):
        if (self.voice_agent_id is None) == (self.agent is None):
            raise ValueError(
                "Provide exactly one of 'voice_agent_id' (saved agent UUID) or 'agent' (inline DSL)."
            )
        return self


class VoiceRunResponse(BaseModel):
    run_id: str
    status: Literal["succeeded", "failed"]
    data: Dict[str, Any] = Field(default_factory=dict)
    mock: bool = True
    error: Optional[str] = None


def _sanitize_for_eval_input(obj: Any, *, _max_depth: int = 6) -> Any:
    if _max_depth <= 0:
        return "[TRUNCATED]"
    if isinstance(obj, dict):
        return {
            str(k): _sanitize_for_eval_input(v, _max_depth=_max_depth - 1)
            for k, v in obj.items()
        }
    if isinstance(obj, list):
        return [_sanitize_for_eval_input(v, _max_depth=_max_depth - 1) for v in obj]
    if isinstance(obj, str) and len(obj) > 2000:
        return {"_type": "large_string", "chars": len(obj)}
    return obj


@router.post("/validate", response_model=VoiceValidateResponse)
def validate_voice(req: VoiceValidateRequest):
    try:
        validate_voice_agent(req.agent)
        return VoiceValidateResponse(valid=True)
    except VoiceValidationError as exc:
        return VoiceValidateResponse(valid=False, errors=exc.errors)


@router.post("/run", response_model=VoiceRunResponse)
def run_voice(req: VoiceRunRequest):
    run_id = str(uuid4())
    start = time.perf_counter()

    try:
        definition = resolve_voice_agent(
            voice_agent_id=req.voice_agent_id,
            agent=req.agent,
        )
        validate_voice_agent(definition)

        set_workflow_context(
            request_id=run_id,
            run_id=run_id,
            workflow_id=definition.id,
        )

        try:
            create_run_row(
                run_id=run_id,
                kind="voice_call",
                workflow_id=definition.id,
                workflow_uuid=None,
                agent_id=str(req.voice_agent_id) if req.voice_agent_id else None,
                status="running",
                request_id=run_id,
                env=None,
                input_payload=_sanitize_for_eval_input(req.input or {}),
            )
        except Exception:
            logger.exception("create_run_row failed for voice_call")

        result = run_voice_agent(definition, req.input or {})
        elapsed_ms = int((time.perf_counter() - start) * 1000)

        output_node = next((n for n in definition.nodes if n.type == "call_output"), None)
        out_cfg = (output_node.config if output_node else {}) or {}
        status_key = out_cfg.get("call_status_key") or "call_status"
        ptp_key = out_cfg.get("ptp_date_key") or "ptp_date"
        transcript_key = out_cfg.get("transcript_key") or "transcript"

        output_summary = {
            "call_status": result.get(status_key),
            "ptp_date": result.get(ptp_key),
            "duration_seconds": result.get("duration_seconds"),
            "mock": result.get("mock", True),
        }

        try:
            insert_log_event(
                run_id=run_id,
                level="info",
                message="Voice mock call completed",
                node_type="call_script",
                payload={
                    "transcript": result.get(transcript_key),
                    "system_prompt": result.get("system_prompt"),
                },
            )
            finish_run_row(
                run_id=run_id,
                status="succeeded",
                duration_ms=elapsed_ms,
                error=None,
                output_summary=output_summary,
            )
        except Exception:
            logger.exception("finish_run_row failed for voice_call")

        # Strip internal field from client response
        client_data = {k: v for k, v in result.items() if k != "system_prompt"}

        return VoiceRunResponse(
            run_id=run_id,
            status="succeeded",
            data=client_data,
            mock=True,
        )
    except VoiceValidationError as exc:
        elapsed_ms = int((time.perf_counter() - start) * 1000)
        err = "; ".join(exc.errors)
        try:
            finish_run_row(
                run_id=run_id,
                status="failed",
                duration_ms=elapsed_ms,
                error=err,
                output_summary={},
            )
        except Exception:
            pass
        return VoiceRunResponse(run_id=run_id, status="failed", data={}, error=err)
    except HTTPException:
        raise
    except Exception as exc:
        elapsed_ms = int((time.perf_counter() - start) * 1000)
        logger.exception("voice run failed")
        try:
            finish_run_row(
                run_id=run_id,
                status="failed",
                duration_ms=elapsed_ms,
                error=str(exc),
                output_summary={},
            )
        except Exception:
            pass
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    finally:
        clear_all_context()


@router.post("/vapi/webhook")
async def vapi_webhook(request: Request):
    """
    Vapi server URL handler. On end-of-call-report:
    - finish voice_call eval row
    - resume paused workflow via wait_key in call metadata
    """
    try:
        body = await request.json()
    except Exception:
        return {"received": True}

    if not isinstance(body, dict):
        return {"received": True}

    message = body.get("message")
    if not isinstance(message, dict):
        return {"received": True}

    msg_type = message.get("type")
    if msg_type != "end-of-call-report":
        return {"received": True}

    call = message.get("call") if isinstance(message.get("call"), dict) else {}
    metadata = call.get("metadata") if isinstance(call.get("metadata"), dict) else {}
    wait_key = str(metadata.get("wait_key") or "").strip()
    voice_eval_run_id = str(metadata.get("voice_eval_run_id") or "").strip()

    outcome = map_vapi_outcome(body)
    if not wait_key:
        logger.warning("vapi webhook missing wait_key in call.metadata")
        return {"received": True}

    transcript = outcome.get("transcript") or []
    output_summary = {
        "call_status": outcome.get("call_status"),
        "ptp_date": outcome.get("ptp_date"),
        "duration_seconds": outcome.get("duration_seconds"),
        "mock": outcome.get("mock", False),
        "vapi_call_id": outcome.get("vapi_call_id"),
    }

    if voice_eval_run_id:
        try:
            insert_log_event(
                run_id=voice_eval_run_id,
                level="info",
                message="Vapi web call completed",
                node_type="voice_call",
                payload={"transcript": transcript, "outcome": outcome},
            )
            finish_run_row(
                run_id=voice_eval_run_id,
                status="succeeded",
                duration_ms=None,
                error=None,
                output_summary=output_summary,
            )
        except Exception:
            logger.exception("finish_run_row failed for vapi voice_call")

    try:
        resume_waiting_workflow(wait_key=wait_key, payload=outcome, request_id=wait_key)
    except WorkflowResumeError as exc:
        logger.warning("workflow resume after vapi webhook failed: %s", exc.detail)
    except Exception:
        logger.exception("workflow resume after vapi webhook failed")

    return {"received": True}
